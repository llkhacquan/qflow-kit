//! ASCII pets shown in the card corner. Each pet is a
//! set of 3-line frames per status (idle/working/asking). Frames are authored
//! left-aligned (leading spaces baked in), so rendering left-aligns each line
//! within the block rather than centering lines independently.

pub struct PetPreset {
    pub name: &'static str,
    pub idle: &'static [&'static [&'static str; 3]],
    pub working: &'static [&'static [&'static str; 3]],
    pub asking: &'static [&'static [&'static str; 3]],
}

const CAT: PetPreset = PetPreset {
    name: "Cat",
    idle: &[
        &[" /\\_/\\", "( -.- )", " > ^ <"],
        &[" /\\_/\\", "( -.- )z", " > ^ < "],
    ],
    working: &[
        &[" /\\_/\\", "( o.o )", " > ^ <"],
        &[" /\\_/\\", "( ^.^ )", " > ^ <"],
    ],
    asking: &[&[" /\\_/\\?", "( O.O )", " > ^ < "]],
};

const FOX: PetPreset = PetPreset {
    name: "Fox",
    idle: &[
        &["/\\_/\\ ", "( -.- )", " \\ w / "],
        &["/\\_/\\ ", "( -.- )z", " \\ w / "],
    ],
    working: &[
        &["/\\_/\\ ", "( o.o )", " \\ w / "],
        &["/\\_/\\ ", "( ^.^ )", " \\ w / "],
    ],
    asking: &[&["/\\_/\\?", "( O.O )", " \\ w / "]],
};

pub const PET_PRESETS: &[PetPreset] = &[
    PetPreset {
        name: "None",
        idle: &[],
        working: &[],
        asking: &[],
    },
    CAT,
    PetPreset {
        name: "Plant",
        idle: &[
            &["  \u{1F331}  ", "  |/  ", "  |   "],
            &["  \u{1F33F}  ", " \\|/  ", "  |   "],
        ],
        working: &[
            &["  \u{1F33F}  ", " \\|/  ", "  |   "],
            &["  \u{1F33B}  ", " \\|/  ", "  |   "],
        ],
        asking: &[&["  \u{1F338}? ", " \\|/  ", "  |   "]],
    },
    PetPreset {
        name: "Bunny",
        idle: &[
            &["(\\(\\   ", "( -.-)  ", "o_(\")(\")"],
            &["(\\(\\   ", "( -.- )z", "o_(\")(\")"],
        ],
        working: &[
            &["(\\(\\   ", "( o.o)  ", "o_(\")(\")"],
            &["(\\(\\   ", "( ^.^)  ", "o_(\")(\")"],
        ],
        asking: &[&["(\\(\\  ?", "( O.O)  ", "o_(\")(\")"]],
    },
    PetPreset {
        name: "Bear",
        idle: &[
            &["  ʕ  ʔ ", " ( -ᴥ-)", " /|  |\\"],
            &["  ʕ  ʔ ", " (-ᴥ-)z", " /|  |\\"],
        ],
        working: &[
            &["  ʕ  ʔ ", " ( •ᴥ•)", " /|  |\\"],
            &["  ʕ  ʔ ", " ( ◕ᴥ◕)", " /|  |\\"],
        ],
        asking: &[&["  ʕ ?ʔ ", " ( ⊙ᴥ⊙)", " /|  |\\"]],
    },
    // fixed-width art: every line padded to the same width so the block centers
    PetPreset {
        name: "Pikachu",
        idle: &[
            &["|\\   /|", "( -.- )", " >   < "],
            &["|\\   /|", "( -.- )", " >  z< "],
        ],
        working: &[
            &["|\\   /|", "( o.o )", " >   < "],
            &["|\\   /|", "( ^.^ )", " >   < "],
        ],
        asking: &[&["|\\ ? /|", "( O.O )", " >   < "]],
    },
    PetPreset {
        name: "Duck",
        idle: &[
            &[" __   ", "<(o )~", " (___/"],
            &[" __   ", "<(o )/", " (___/"],
        ],
        working: &[
            &[" __   ", "<(o )~", " (___/"],
            &[" __   ", "<(O )~", " (___/"],
        ],
        asking: &[&[" __  ?", "<(o )~", " (___/"]],
    },
    FOX,
    PetPreset {
        name: "Ghost",
        idle: &[
            &[" .--. ", "(o..o)", " \\~~/ "],
            &[" .--. ", "(o..o)", " /~~\\ "],
        ],
        working: &[
            &[" .--. ", "(O..O)", " \\~~/ "],
            &[" .--. ", "(O..O)", " /~~\\ "],
        ],
        asking: &[&[" .--.?", "(o..o)", " \\~~/ "]],
    },
    PetPreset {
        name: "Toon cat",
        ..CAT
    },
    PetPreset {
        name: "Toon dog",
        idle: &[
            &["/^ ^\\ ", "( -.-)", " (u u)"],
            &["/^ ^\\ ", "( -.-)", " (u_u)"],
        ],
        working: &[
            &["/^ ^\\ ", "( o.o)", " (u u)"],
            &["/^ ^\\ ", "( ^.^)", " (u u)"],
        ],
        asking: &[&["/^ ^\\?", "( O.O)", " (u u)"]],
    },
    PetPreset {
        name: "Toon fox",
        ..FOX
    },
    PetPreset {
        name: "Random",
        ..CAT
    },
];

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum PetStatus {
    Idle,
    Working,
    Asking,
}

// Index 0 is "None"; any other index is a real pet.
pub fn pet_has(pet_idx: usize) -> bool {
    pet_idx % PET_PRESETS.len() != 0
}

// pet_frame returns the animation frame for a pet+status, or None when that
// status has no art (e.g. the "None" pet). Advances one frame every 8 ticks.
pub fn pet_frame(
    pet_idx: usize,
    frame: usize,
    status: PetStatus,
) -> Option<&'static [&'static str; 3]> {
    let preset = &PET_PRESETS[pet_idx % PET_PRESETS.len()];
    let frames = match status {
        PetStatus::Idle => preset.idle,
        PetStatus::Working => preset.working,
        PetStatus::Asking => preset.asking,
    };
    if frames.is_empty() {
        return None;
    }
    let slow_frame = frame / 8;
    Some(frames[slow_frame % frames.len()])
}

// pet_max_width is the widest line across every frame of a pet — used to
// reserve horizontal space so the pet never clips or shifts between frames.
pub fn pet_max_width(pet_idx: usize) -> usize {
    let preset = &PET_PRESETS[pet_idx % PET_PRESETS.len()];
    preset
        .idle
        .iter()
        .chain(preset.working.iter())
        .chain(preset.asking.iter())
        .flat_map(|f| f.iter())
        .map(|s| unicode_width::UnicodeWidthStr::width(*s))
        .max()
        .unwrap_or(0)
}
