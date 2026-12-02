//! The pages a person goes back to: their recent ones and their favorites, an agent's apart from
//! another's as its logins are.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

const KEPT: usize = 30;
const SHOWN: usize = 8;

/// A page to go back to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    /// Where it is.
    pub url: String,
    /// What it is called.
    pub title: String,
}

/// What a new tab offers.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Offered {
    /// The last one first.
    pub favorites: Vec<Place>,
    /// The last one first.
    pub recents: Vec<Place>,
}

/// Every agent's.
#[derive(Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Places(HashMap<String, Offered>);

/// The same page however it was reached: a fragment is a place in it.
fn same(a: &str, b: &str) -> bool {
    a.split('#').next() == b.split('#').next()
}

impl Places {
    fn of(&mut self, agent: &str) -> &mut Offered {
        self.0.entry(agent.to_owned()).or_default()
    }

    /// The person was there. Its title comes after the page does, so one that is not known keeps
    /// what it was called before.
    pub fn visited(&mut self, agent: &str, url: &str, title: &str) {
        let recents = &mut self.of(agent).recents;
        let known = recents.iter().position(|place| same(&place.url, url));
        let before = known.map_or_else(String::new, |at| recents.remove(at).title);
        let title = if title.is_empty() {
            before
        } else {
            title.to_owned()
        };
        recents.insert(
            0,
            Place {
                url: url.to_owned(),
                title,
            },
        );
        recents.truncate(KEPT);
    }

    /// Whether what it is called changed.
    pub fn titled(&mut self, agent: &str, url: &str, title: &str) -> bool {
        let found = self
            .of(agent)
            .recents
            .iter_mut()
            .find(|place| same(&place.url, url));
        match found {
            Some(place) if !title.is_empty() && place.title != title => {
                title.clone_into(&mut place.title);
                true
            }
            _ => false,
        }
    }

    /// The favorites, and the recent ones that are not among them.
    pub fn offered(&self, agent: &str) -> Offered {
        let Some(Offered { favorites, recents }) = self.0.get(agent) else {
            return Offered::default();
        };
        let other = |place: &&Place| !favorites.iter().any(|kept| same(&kept.url, &place.url));
        Offered {
            favorites: favorites.clone(),
            recents: recents.iter().filter(other).take(SHOWN).cloned().collect(),
        }
    }

    pub fn is_favorite(&self, agent: &str, url: &str) -> bool {
        self.0
            .get(agent)
            .is_some_and(|places| places.favorites.iter().any(|place| same(&place.url, url)))
    }

    pub fn set_favorite(&mut self, agent: &str, place: Place, on: bool) {
        let favorites = &mut self.of(agent).favorites;
        favorites.retain(|kept| !same(&kept.url, &place.url));
        if on {
            favorites.insert(0, place);
        }
    }

    pub fn forget(&mut self, agent: &str, url: &str) {
        self.of(agent)
            .recents
            .retain(|place| !same(&place.url, url));
    }

    /// Favorites were chosen and not collected: they stay.
    pub fn clear_recents(&mut self, agent: &str) {
        self.of(agent).recents.clear();
    }
}

#[cfg(test)]
#[allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]
mod tests {
    use super::*;

    fn place(url: &str, title: &str) -> Place {
        Place {
            url: url.to_owned(),
            title: title.to_owned(),
        }
    }

    #[test]
    fn a_page_is_there_once_however_it_was_reached_and_the_last_is_first() {
        let mut places = Places::default();
        places.visited("ada", "https://a.example/", "A");
        places.visited("ada", "https://b.example/", "");
        places.visited("ada", "https://a.example/#there", "");
        assert!(places.titled("ada", "https://b.example/", "B"));
        assert!(!places.titled("ada", "https://b.example/", "B"));
        assert!(!places.titled("ada", "https://c.example/", "C"));
        assert_eq!(
            places.offered("ada").recents,
            [
                place("https://a.example/#there", "A"),
                place("https://b.example/", "B")
            ]
        );
        assert_eq!(places.offered("theo"), Offered::default());
    }

    #[test]
    fn a_favorite_is_offered_once_and_outlives_the_history() {
        let mut places = Places::default();
        for n in 0..50 {
            places.visited("ada", &format!("https://{n}.example/"), "");
        }
        places.set_favorite("ada", place("https://49.example/#x", "Last"), true);
        let offered = places.offered("ada");
        assert_eq!(offered.recents.len(), SHOWN);
        assert_eq!(offered.recents[0].url, "https://48.example/");
        assert!(places.is_favorite("ada", "https://49.example/"));
        assert!(!places.is_favorite("theo", "https://49.example/"));
        places.forget("ada", "https://48.example/");
        assert_eq!(places.offered("ada").recents[0].url, "https://47.example/");
        places.clear_recents("ada");
        assert!(places.offered("ada").recents.is_empty());
        assert_eq!(places.offered("ada").favorites.len(), 1);
        places.set_favorite("ada", place("https://49.example/", ""), false);
        assert!(places.offered("ada").favorites.is_empty());
    }
}
