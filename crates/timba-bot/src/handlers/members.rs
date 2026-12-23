//! Who is still in a group, for the lists that show only its members.

use std::collections::HashMap;

use futures::{stream, StreamExt};
use timba_runtime::time::now_ms;
use timba_runtime::warn;

use crate::app::App;
use crate::store::Result;

pub const CHECKED_AT_ONCE: usize = 8;
const IN_VAIN: usize = 5;
/// How long the bot trusts what Telegram said about a member.
const MEMBERSHIP_LIFE_MS: i64 = 30 * 60 * 1000;

/// Goes with a list when [`Members::is_unclear`].
pub const UNCHECKED: &str =
    "⚠️ I couldn't check if some people are still in this group, so they may be missing. Try again in a moment.";

/// What the bot knows about the people of a list.
pub struct Members<'a> {
    app: &'a App,
    chat_id: i64,
    known: HashMap<String, bool>,
    /// Telegram gave no clear answer about someone, who then counts as not in the group.
    pub is_unclear: bool,
    /// The people since the last clear answer. After [`IN_VAIN`] of them the bot asks no more,
    /// because a list can have hundreds.
    unanswered: usize,
}

impl<'a> Members<'a> {
    /// Reads what Telegram said about these people before.
    pub fn read(app: &'a App, chat_id: i64, ids: &[String]) -> Result<Self> {
        let known = app.stores.games.memberships(chat_id, ids, now_ms() - MEMBERSHIP_LIFE_MS)?;
        Ok(Self { app, chat_id, known, is_unclear: false, unanswered: 0 })
    }

    /// Whether someone is in the group. `None` when a question to Telegram can tell.
    pub fn has(&self, id: &str) -> Option<bool> {
        self.known.get(id).copied().or((self.unanswered >= IN_VAIN).then_some(false))
    }

    /// Asks Telegram about these people, and remembers the clear answers.
    pub async fn ask(&mut self, ids: impl IntoIterator<Item = &String>) {
        let (app, chat_id) = (self.app, self.chat_id);
        let check = |id: String| async move {
            // The statistics keep the address of a wallet without a Telegram account.
            let Ok(telegram_id) = id.parse() else { return (id, false, true) };
            match app.tg.is_chat_member(chat_id, telegram_id).await {
                Ok(is_member) => (id, is_member, true),
                Err(error) => {
                    warn!("Could not check a member of chat {chat_id}: {error}");
                    (id, false, error.is_unknown_person())
                }
            }
        };
        let checks: Vec<_> = ids.into_iter().cloned().map(check).collect();
        let answers: Vec<(String, bool, bool)> = stream::iter(checks).buffered(CHECKED_AT_ONCE).collect().await;
        let clear: Vec<(String, bool)> =
            answers.iter().filter(|answer| answer.2).map(|(id, is, _)| (id.clone(), *is)).collect();
        self.is_unclear |= clear.len() < answers.len();
        self.unanswered = if clear.is_empty() { self.unanswered + answers.len() } else { 0 };
        if let Err(error) = app.stores.games.save_memberships(chat_id, &clear, now_ms()) {
            warn!("Could not remember the members of chat {chat_id}: {error}");
        }
        self.known.extend(answers.into_iter().map(|(id, is_member, _)| (id, is_member)));
    }
}
