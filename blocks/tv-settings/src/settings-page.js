import "./settings-page.scss";
import {
  createRoot,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "@wordpress/element";
import apiFetch from "@wordpress/api-fetch";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  Modal,
  Notice,
  RangeControl,
  Spinner,
  ToggleControl,
} from "@wordpress/components";
import { __, sprintf } from "@wordpress/i18n";
import defaultBackground from "../assets/img/default_background.jpg";

/**
 * The `Instellingen` overview screen.
 *
 * Step 5 of PLAN-cpt-and-kiosk-route.md. Every message and upcoming event in
 * one list with an on/off switch, plus the settings that used to be block
 * attributes.
 *
 * The on/off switch writes `_soli_tv_disabled` on the item itself. In the block
 * it was an attribute serialised into a page's content, which meant the toggle
 * needed a page edit to change, two pages holding the block diverged, and -
 * measured before this change - it never reached the TV at all, because the
 * render callback passed only `selectedGroups` to the front end.
 */

const MESSAGES_ROUTE = "/wp/v2/soli_tv_message";
const SETTINGS_ROUTE = "/wp/v2/settings";

const globals =
  typeof window !== "undefined" && window.SoliTVSettingsPage
    ? window.SoliTVSettingsPage
    : {};

// Both numbers come from PHP, where the screen's own query lives. The list
// reaches further ahead than the screen on purpose, so an event can be switched
// off before it ever appears: rows past the screen's horizon are marked, not
// dropped.
const EVENT_HORIZON = Number(globals.eventHorizon) || 100;
const KIOSK_EVENT_LIMIT = Number(globals.kioskEventLimit) || 20;
const EVENTS_ROUTE = `/soli_event/v1/events/future/1/${EVENT_HORIZON}`;

/**
 * The wp-admin edit screen for one post.
 *
 * Every row in the list is a post - a message or an event - and the reason to
 * open one from here is the same in both cases: the switch says whether it goes
 * on the screen, everything else about it is edited on the post itself.
 */
function editUrl(id) {
  const template = globals.editUrlTemplate;

  return template && id ? template.replace("__ID__", String(id)) : "";
}

/** `/tv/` showing just this one item, whatever its switch says. */
function previewUrl(type, id) {
  const template = globals.previewUrlTemplate;

  return template && id
    ? template.replace("__TYPE__", type).replace("__ID__", String(id))
    : "";
}

/** A small rendition of a post's featured image, from an `_embed` response. */
function featuredThumb(record) {
  const media = record?._embedded?.["wp:featuredmedia"]?.[0];
  const sizes = media?.media_details?.sizes || {};

  return (
    sizes.medium?.source_url ||
    sizes.thumbnail?.source_url ||
    media?.source_url ||
    ""
  );
}

function SettingsPage() {
  const [messages, setMessages] = useState(null);
  const [events, setEvents] = useState([]);
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    apiFetch({
      // context=edit for two reasons: `title.raw` exists only there, and
      // the page already requires edit_posts anyway.
      path:
        MESSAGES_ROUTE +
        "?per_page=100&status=publish,draft&orderby=menu_order&order=asc&context=edit&_embed=wp:featuredmedia",
    })
      .then(setMessages)
      .catch((e) => {
        setMessages([]);
        setError(e.message || __("Berichten laden mislukte.", "soli-tv"));
      });

    apiFetch({ path: SETTINGS_ROUTE })
      .then((all) => setSettings(all.soli_tv_settings))
      .catch((e) =>
        setError(e.message || __("Instellingen laden mislukte.", "soli-tv")),
      );

    // The event plugin is optional, so a failure here is not an error the
    // screen should report: the list simply has no events in it.
    if (globals.eventsPluginActive) {
      apiFetch({ path: EVENTS_ROUTE })
        // The endpoint answers { events, totalEvents, totalPages }, not
        // a bare array.
        .then((result) => withEventMeta(result?.events || []))
        .then(setEvents)
        .catch(() => setEvents([]));
    }
  }, []);

  // Which events have a date the screen would accept at all. A post can own
  // several dates and only some of them public, so this is computed over every
  // row before they are collapsed into one switch per post.
  const publicPostIds = useMemo(
    () =>
      new Set(
        events
          .filter((event) => !event.status || event.status === "PUBLIC")
          .map((event) => Number(event.post_id)),
      ),
    [events],
  );

  const saveSettings = useCallback((next) => {
    setSettings(next);

    apiFetch({
      path: SETTINGS_ROUTE,
      method: "POST",
      data: { soli_tv_settings: next },
    }).catch((e) =>
      setError(e.message || __("Instellingen opslaan mislukte.", "soli-tv")),
    );
  }, []);

  if (messages === null || settings === null) {
    return (
      <div className="soli-tv-settings">
        <h1>{__("Tv instellingen", "soli-tv")}</h1>
        <Spinner />
      </div>
    );
  }

  return (
    <div className="soli-tv-settings">
      <h1>{__("Tv instellingen", "soli-tv")}</h1>

      {error && (
        <Notice status="error" onRemove={() => setError("")}>
          {error}
        </Notice>
      )}

      <SlideList
        title={__("Tv berichten", "soli-tv")}
        items={messages.map(messageToItem)}
        empty={__("Nog geen tv berichten.", "soli-tv")}
        action={
          globals.newMessageUrl && (
            <Button variant="secondary" href={globals.newMessageUrl}>
              {__("Nieuw bericht", "soli-tv")}
            </Button>
          )
        }
        onError={setError}
      />

      <SlideList
        title={__("Agenda", "soli-tv")}
        items={dedupeById(
          events.map((event, index) =>
            eventToItem(event, index, settings, publicPostIds),
          ),
        )}
        empty={
          globals.eventsPluginActive
            ? __("Geen komende activiteiten.", "soli-tv")
            : __(
                "De agenda-plugin is niet actief, dus er staan geen activiteiten op het scherm.",
                "soli-tv",
              )
        }
        action={
          <ToggleControl
            className="soli-tv-setting--only-concerts"
            label={__("Alleen concerten uit de agenda", "soli-tv")}
            checked={!!settings.onlyConcerts}
            onChange={(onlyConcerts) =>
              saveSettings({ ...settings, onlyConcerts })
            }
          />
        }
        onError={setError}
      />

      <Card className="soli-tv-settings__card">
        <CardHeader>
          <h2>{__("Weergave", "soli-tv")}</h2>
        </CardHeader>
        <CardBody>
          <RangeControl
            className="soli-tv-setting--delay"
            label={__("Seconden per slide", "soli-tv")}
            value={settings.delay}
            min={5}
            max={120}
            onChange={(delay) => saveSettings({ ...settings, delay })}
          />
        </CardBody>
      </Card>
    </div>
  );
}

/**
 * One list of items with a switch each.
 *
 * The switch is optimistic and reverts on failure, because the alternative is a
 * spinner per row for a write that normally takes a moment. What is kept per
 * row is the written meta, not the switch position: whether a row is on also
 * depends on `onlyConcerts`, which can change while the page is open.
 */
function SlideList({ title, items, empty, action, onError }) {
  const [written, setWritten] = useState({});
  const [previewing, setPreviewing] = useState(null);

  const toggle = (item, flags) => (on) => {
    const key = item.type + ":" + item.id;
    const meta = switchMeta(item, on);

    setWritten((current) => ({ ...current, [key]: { ...flags, ...meta } }));

    apiFetch({
      path: `/wp/v2/${item.restBase}/${item.id}`,
      method: "POST",
      data: { meta: toRestMeta(meta) },
    }).catch((e) => {
      setWritten((current) => ({ ...current, [key]: flags }));
      onError(
        e.message ||
          sprintf(
            /* translators: %s: title of the slide. */
            __("%s kon niet worden bijgewerkt.", "soli-tv"),
            item.title,
          ),
      );
    });
  };

  return (
    <Card className="soli-tv-settings__card">
      <CardHeader className="soli-tv-settings__header">
        <h2>{title}</h2>
        {action}
      </CardHeader>
      <CardBody>
        {!items.length && <p>{empty}</p>}

        {!!items.length && (
          <div className="soli-tv-settings__list">
            {items.map((item) => {
              const key = item.type + ":" + item.id;
              const flags = written[key] || item.flags;
              const on = isOn(item, flags);
              const note = on ? item.noteOn : item.noteOff;
              const label = item.title || __("(zonder titel)", "soli-tv");

              return (
                <div
                  className={
                    "soli-tv-settings__row" + (on ? "" : " is-off")
                  }
                  data-slide-type={item.type}
                  data-slide-id={item.id}
                  key={key}
                >
                  <Thumbnail
                    item={item}
                    label={label}
                    onOpen={() => setPreviewing(item)}
                  />
                  <ToggleControl
                    className="soli-tv-settings__switch"
                    label={label}
                    checked={on}
                    onChange={toggle(item, flags)}
                  />
                  <span className="soli-tv-settings__meta">{item.detail}</span>
                  {note && (
                    <span className="soli-tv-settings__note">{note}</span>
                  )}
                  {item.editUrl && (
                    <a className="soli-tv-settings__edit" href={item.editUrl}>
                      {__("bewerken", "soli-tv")}
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardBody>

      {previewing && (
        <PreviewModal
          item={previewing}
          onClose={() => setPreviewing(null)}
        />
      )}
    </Card>
  );
}

/**
 * Whether a row is on the screen as far as its switch goes.
 *
 * A non-concert while `onlyConcerts` is set starts off; switching it on writes
 * `_soli_tv_override` rather than clearing a flag, so turning `onlyConcerts`
 * off later does not leave a trail of forced events behind.
 */
function isOn(item, flags) {
  if (flags.disabled) {
    return false;
  }

  return !item.filteredOut || !!flags.override;
}

function switchMeta(item, on) {
  if (item.filteredOut) {
    return on ? { disabled: false, override: true } : { override: false };
  }

  return { disabled: !on };
}

function toRestMeta(meta) {
  const rest = {};

  if ("disabled" in meta) {
    rest._soli_tv_disabled = meta.disabled;
  }

  if ("override" in meta) {
    rest._soli_tv_override = meta.override;
  }

  return rest;
}

/** The item's picture, and the button that opens its preview. */
function Thumbnail({ item, label, onOpen }) {
  const textOnly = item.layout === "text_only";
  const src = textOnly ? "" : item.thumb || defaultBackground;

  return (
    <button
      type="button"
      className={
        "soli-tv-settings__thumb" + (textOnly ? " is-text-only" : "")
      }
      onClick={onOpen}
      disabled={!item.previewUrl}
      aria-label={sprintf(
        /* translators: %s: title of the slide. */
        __("Voorbeeld van %s", "soli-tv"),
        label,
      )}
    >
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={(event) => {
            // A deleted or never-synced upload: show what the screen falls back to.
            if (!event.currentTarget.src.endsWith(defaultBackground)) {
              event.currentTarget.src = defaultBackground;
            }
          }}
        />
      ) : (
        <span aria-hidden="true">{label}</span>
      )}
    </button>
  );
}

/** The width /tv/ is designed for; the preview renders at it and scales down. */
const SCREEN_WIDTH = 1920;
const SCREEN_HEIGHT = 1080;

/**
 * The real slide, rendered by /tv/ itself in an iframe.
 *
 * The slides size everything in `vw` and `vh`, so drawing them into a small box
 * on this page would lay them out against the admin window instead. An iframe
 * at screen size, scaled down, is the screen.
 */
function PreviewModal({ item, onClose }) {
  const frameRef = useRef(null);
  const [scale, setScale] = useState(0);

  useLayoutEffect(() => {
    const node = frameRef.current;

    if (!node) {
      return undefined;
    }

    const observer = new ResizeObserver(([entry]) =>
      setScale(entry.contentRect.width / SCREEN_WIDTH),
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  return (
    <Modal
      className="soli-tv-settings__preview-modal"
      title={item.title || __("(zonder titel)", "soli-tv")}
      onRequestClose={onClose}
      size="large"
    >
      <div className="soli-tv-settings__preview" ref={frameRef}>
        {scale > 0 && (
          <iframe
            title={__("Voorbeeld op het scherm", "soli-tv")}
            src={item.previewUrl}
            width={SCREEN_WIDTH}
            height={SCREEN_HEIGHT}
            style={{ transform: `scale(${scale})` }}
          />
        )}
      </div>
    </Modal>
  );
}

/**
 * Adds `_soli_tv_disabled` to events from the event plugin's own endpoint.
 *
 * That endpoint knows which events are upcoming, which `wp/v2` cannot express
 * (the date is meta), but it returns the event plugin's own shape and knows
 * nothing about this plugin's meta. One extra `wp/v2/soli_event?include=` call
 * fetches the flag for exactly the ids already in hand, rather than a request
 * per row.
 */
function withEventMeta(events) {
  // post_id, never id: `id` is the row id of the event plugin's date table,
  // and one post can own several date rows. This plugin's flag lives on the
  // post, so it covers every date of that event.
  const ids = [
    ...new Set(events.map((event) => Number(event.post_id)).filter(Boolean)),
  ];

  if (!ids.length) {
    return Promise.resolve(events);
  }

  return (
    apiFetch({
      path:
        "/wp/v2/soli_event?context=edit&per_page=100&_embed=wp:featuredmedia&include=" +
        ids.join(","),
    })
      .then((records) => {
        const byId = {};

        records.forEach((record) => {
          byId[record.id] = record;
        });

        return events.map((event) => {
          const record = byId[Number(event.post_id)];

          return {
            ...event,
            disabled_on_tv: !!record?.meta?._soli_tv_disabled,
            override_on_tv: !!record?.meta?._soli_tv_override,
            thumb: featuredThumb(record),
          };
        });
      })
      // A failure here costs the flags, not the list: showing the events as
      // enabled beats showing no agenda at all.
      .catch(() => events)
  );
}

function messageToItem(message) {
  const window = [message.meta?._soli_tv_start, message.meta?._soli_tv_end]
    .filter(Boolean)
    .map(formatDate);

  return {
    id: message.id,
    type: "message",
    restBase: "soli_tv_message",
    title: message.title?.raw || message.title?.rendered || "",
    flags: { disabled: !!message.meta?._soli_tv_disabled },
    filteredOut: false,
    detail: window.length
      ? window.join(" – ")
      : __("altijd zichtbaar", "soli-tv"),
    noteOn: messageNote(message),
    noteOff: "",
    layout: message.meta?._soli_tv_layout || "img_text",
    thumb: featuredThumb(message),
    editUrl: editUrl(message.id),
    previewUrl: previewUrl("message", message.id),
  };
}

/**
 * Why a message that is switched on is still not on the screen.
 *
 * The list shows drafts and every window, the screen shows published messages
 * whose window covers right now. A switch that is on and a message that never
 * appears looked like a broken screen; it is almost always one of these three.
 */
function messageNote(message) {
  if (message.status && message.status !== "publish") {
    return __("concept – nog niet op het scherm", "soli-tv");
  }

  const today = localDay(new Date());
  const from = windowDay(message.meta?._soli_tv_start);
  const to = windowDay(message.meta?._soli_tv_end);

  if (from && from > today) {
    return __("begint later – nog niet op het scherm", "soli-tv");
  }

  if (to && to < today) {
    return __("venster verlopen – niet meer op het scherm", "soli-tv");
  }

  return "";
}

/**
 * The date half of a window bound, or "".
 *
 * Both bounds are whole days and inclusive on the screen, so the time part is
 * dropped here too - a note that disagreed with what /tv/ does would be worse
 * than no note.
 */
function windowDay(value) {
  return String(value || "").slice(0, 10);
}

/** Today as `YYYY-MM-DD` in the browser's own timezone, never UTC. */
function localDay(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function eventToItem(event, index, settings, publicPostIds) {
  const filteredOut = !!settings?.onlyConcerts && !event.is_concert;

  return {
    // The switch writes to the post, so the post id is what identifies the
    // row here too. Several dates of one event therefore share a switch.
    id: Number(event.post_id),
    type: "event",
    restBase: "soli_event",
    title: event.post_title || "",
    flags: {
      disabled: !!event.disabled_on_tv,
      override: !!event.override_on_tv,
    },
    filteredOut,
    detail: event.start_date ? formatDate(event.start_date) : "",
    noteOn: eventNote(event, index, publicPostIds),
    noteOff: filteredOut ? __("geen concert", "soli-tv") : "",
    layout: "img_text",
    thumb: event.thumb || "",
    previewUrl: previewUrl("event", Number(event.post_id)),
    // The event post, not the date row: the date row has no edit screen and
    // its id would open whatever unrelated post carries that number.
    editUrl: editUrl(Number(event.post_id)),
  };
}

/**
 * Why an event that is switched on is still not on the screen.
 *
 * `index` is the row's place in the same start_date order the screen queries
 * in, so everything past `KIOSK_EVENT_LIMIT` is simply too far ahead yet - the
 * reason this list reaches further in the first place.
 */
function eventNote(event, index, publicPostIds) {
  // The screen shows PUBLIC dates only. This list is read by editors, whose
  // view of the agenda includes options, bookings awaiting approval and
  // private dates, so it says which of those will never reach the screen.
  if (publicPostIds && !publicPostIds.has(Number(event.post_id))) {
    return __("niet openbaar – niet op het scherm", "soli-tv");
  }

  if (index >= KIOSK_EVENT_LIMIT) {
    return __("verder weg – nog niet op het scherm", "soli-tv");
  }

  return "";
}

/**
 * Collapses several date rows of one event into one switch.
 *
 * Without this an event with three dates shows three identical switches that
 * all write the same post meta, so two of them look broken the moment the
 * first is used.
 */
function dedupeById(items) {
  const seen = new Set();

  return items.filter((item) => {
    if (!item.id || seen.has(item.id)) {
      return false;
    }

    seen.add(item.id);
    return true;
  });
}

/**
 * The admin's own locale, from the `lang` WordPress puts on <html>.
 *
 * Hardcoding nl-NL here made an English admin read "1 mrt 2026" next to
 * labels that had just been translated. The slideshow is a different case and
 * stays Dutch on purpose: that screen hangs in Driehuis and has one audience.
 */
const ADMIN_LOCALE =
  (typeof document !== "undefined" &&
    document.documentElement.getAttribute("lang")) ||
  "nl-NL";

const DATE_FORMAT = new Intl.DateTimeFormat(ADMIN_LOCALE, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatDate(value) {
  const date = new Date(String(value).replace(" ", "T"));

  return isNaN(date.getTime()) ? String(value) : DATE_FORMAT.format(date);
}

const root = document.getElementById("soli-tv-settings-root");

if (root) {
  createRoot(root).render(<SettingsPage />);
}
