//! The sets of Jian's own tools that a request has only once they are looked for.

use crate::tool::Family;

/// Making artifacts and changing them.
pub const ARTIFACTS: Family = Family::Group {
    name: "artifacts",
    words: "artifact artifacts make create write edit update read version versions organize folder \
            folders page website html document report markdown slides deck presentation spreadsheet \
            table csv diagram chart drawing component mermaid rename move pin duplicate delete",
};

/// Who may open an artifact.
pub const SHARING: Family = Family::Group {
    name: "sharing artifacts",
    words: "share sharing publish public link private access visibility permission",
};

/// The people an agent knows.
pub const PEOPLE: Family = Family::Group {
    name: "people",
    words: "contact person who phone number address block rename",
};

/// The run's browser.
pub const BROWSER: Family = Family::Group {
    name: "browser",
    words: "web site url link visit read fetch internet online click type fill form press button \
            sign up search page",
};

/// The screen of the computer the agent is on.
pub const COMPUTER: Family = Family::Group {
    name: "computer",
    words: "screen screenshot desktop app application window mouse pointer click type keyboard press \
            drag scroll menu open control see",
};

/// Being woken later, and what is done at its time.
pub const LATER: Family = Family::Group {
    name: "later and schedules",
    words: "remind reminder schedule timer alarm delay tomorrow wait every daily weekly monthly day \
            week month monday tuesday wednesday thursday friday saturday sunday recurring repeat \
            routine cron",
};
