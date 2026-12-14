//! Wall-clock time in the user's own time zone: when a capture or a recording was made.

use std::time::SystemTime;

use time::format_description::well_known::Rfc3339;
use time::{OffsetDateTime, UtcOffset};

/// A moment, with the offset of the time zone it was read in.
pub type Moment = OffsetDateTime;

/// Now, in local time. Falls back to UTC if Windows cannot say the local offset.
pub fn now() -> Moment {
    OffsetDateTime::now_local().unwrap_or_else(|_| OffsetDateTime::now_utc())
}

/// A file time, in the local offset that applied at that moment.
pub fn local(at: SystemTime) -> Moment {
    in_local_offset(OffsetDateTime::from(at))
}

fn in_local_offset(at: Moment) -> Moment {
    UtcOffset::local_offset_at(at).map_or(at, |offset| at.to_offset(offset))
}

/// As stored in sidecars and video tags, such as `2026-12-08T14:30:05.123+07:00`.
pub fn rfc3339(at: Moment) -> String {
    at.format(&Rfc3339).unwrap_or_default()
}

/// Reads what `rfc3339` wrote, in local time.
pub fn parse_rfc3339(text: &str) -> Option<Moment> {
    OffsetDateTime::parse(text, &Rfc3339).ok().map(in_local_offset)
}

/// The date and time part of a capture's file name, such as `2026-12-08_143005`.
pub fn file_stamp(at: Moment) -> String {
    format!(
        "{:04}-{:02}-{:02}_{:02}{:02}{:02}",
        at.year(),
        u8::from(at.month()),
        at.day(),
        at.hour(),
        at.minute(),
        at.second()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::{Date, Month};

    fn at(offset_hours: i8) -> Moment {
        Date::from_calendar_date(2026, Month::December, 8)
            .unwrap()
            .with_hms_milli(4, 3, 5, 120)
            .unwrap()
            .assume_offset(UtcOffset::from_hms(offset_hours, 0, 0).unwrap())
    }

    #[test]
    fn file_stamp_pads_every_field() {
        assert_eq!(file_stamp(at(7)), "2026-12-08_040305");
    }

    #[test]
    fn rfc3339_keeps_the_offset_and_reads_back() {
        let text = rfc3339(at(7));
        assert_eq!(text, "2026-12-08T04:03:05.12+07:00");
        assert_eq!(parse_rfc3339(&text).unwrap(), at(7));
    }

    #[test]
    fn parse_reads_what_chrono_wrote() {
        let parsed = parse_rfc3339("2026-12-08T04:03:05.120000000+07:00").unwrap();
        assert_eq!(parsed, at(7));
    }

    #[test]
    fn parse_rejects_text_that_is_not_a_time() {
        assert!(parse_rfc3339("yesterday").is_none());
    }
}
