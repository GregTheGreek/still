use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};

/// The error every Still command returns. The frontend receives it as
/// `{ kind, message }` (see `CommandError` in src/platform/commands.ts).
#[derive(Debug)]
pub enum CommandError {
    /// The file changed on disk since the window last read or wrote it.
    Conflict,
    /// Another window saved its workspaces before this one.
    WorkspaceConflict,
    NotFound(String),
    /// A path outside the library folder.
    OutsideLibrary(String),
    /// The target name is already taken.
    Exists(String),
    Invalid(String),
    Io(String),
}

impl CommandError {
    fn kind(&self) -> &'static str {
        match self {
            Self::Conflict | Self::WorkspaceConflict => "Conflict",
            Self::NotFound(_) => "NotFound",
            Self::OutsideLibrary(_) => "OutsideLibrary",
            Self::Exists(_) => "Exists",
            Self::Invalid(_) => "Invalid",
            Self::Io(_) => "Io",
        }
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Conflict => write!(f, "The file changed on disk."),
            Self::WorkspaceConflict => write!(
                f,
                "Workspaces changed in another window. Reopen Customize Still and try again."
            ),
            Self::NotFound(m)
            | Self::OutsideLibrary(m)
            | Self::Exists(m)
            | Self::Invalid(m)
            | Self::Io(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for CommandError {}

impl From<std::io::Error> for CommandError {
    fn from(e: std::io::Error) -> Self {
        match e.kind() {
            std::io::ErrorKind::NotFound => Self::NotFound(e.to_string()),
            std::io::ErrorKind::AlreadyExists => Self::Exists(e.to_string()),
            _ => Self::Io(e.to_string()),
        }
    }
}

impl From<tauri::Error> for CommandError {
    fn from(e: tauri::Error) -> Self {
        Self::Io(e.to_string())
    }
}

impl Serialize for CommandError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut st = s.serialize_struct("CommandError", 2)?;
        st.serialize_field("kind", self.kind())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

pub type CmdResult<T> = Result<T, CommandError>;
