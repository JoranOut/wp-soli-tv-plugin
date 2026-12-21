<?php

namespace Soli\TV;

if (!defined('ABSPATH')) exit;

/**
 * `/tv/` - the screen itself.
 *
 * Step 7 of PLAN-cpt-and-kiosk-route.md. A plugin-owned route rather than a
 * page carrying a block, because the page cost around 55 KB of theme and core
 * scaffolding the slideshow never used: measured 2026-09-09, 97,518 bytes of
 * HTML of which 38,992 was inline CSS (`global-styles` alone 18 KB) and 39,979
 * was the theme's header, nav and footer.
 *
 * The URL is always `/tv/`. That needs pretty permalinks: with the plain
 * structure the path 404s at Apache before WordPress runs, which is why
 * `.wp-env.json` sets a permalink structure on start. The `soli_tv` query var
 * is not registered as public, so `?soli_tv=1` on another URL does nothing; it
 * is set only when the request matched the `/tv/` rule.
 *
 * The slides are printed into the document as one JSON payload rather than
 * fetched. The screen then paints on first load without waiting on REST, and
 * keeps showing the last render if a later poll fails.
 */

const KIOSK_QUERY_VAR = 'soli_tv';
const KIOSK_PATH = 'tv';

/** Bumped whenever the rewrite rule changes, to force one flush. */
const KIOSK_REWRITE_VERSION = '1';

/**
 * How many upcoming event dates the screen carries.
 *
 * This is the whole of the screen's agenda: these dates get a slide each *and*
 * they are the list on the panel beside every event slide. One number, so the
 * rotation can never run past what the panel says is coming.
 *
 * Eight is what fits that panel on a 1080-high screen. Raising it lengthens the
 * loop and clips the panel, so raise the row budget with it.
 *
 * The `Instellingen` list reaches much further (see `SETTINGS_EVENT_HORIZON`),
 * because an event has to be switchable off before it ever comes into view.
 * That list is not what the screen shows.
 */
const KIOSK_EVENT_LIMIT = 8;

/** How long a built payload is reused, in seconds. */
const KIOSK_CACHE_TTL = 60;

const KIOSK_CACHE_KEY = 'soli_tv_kiosk_payload';

/**
 * `/tv/?preview=message-12` or `event-34`: one slide, for the previews on the
 * Instellingen screen. Editors only; anyone else gets the normal screen.
 */
const KIOSK_PREVIEW_ARG = 'preview';

add_action('init', 'Soli\TV\soli_tv_add_kiosk_route', 8);
add_action('parse_request', 'Soli\TV\soli_tv_mark_kiosk_request');
add_action('template_redirect', 'Soli\TV\soli_tv_maybe_render_kiosk');

add_action('save_post', 'Soli\TV\soli_tv_flush_kiosk_cache');
add_action('deleted_post', 'Soli\TV\soli_tv_flush_kiosk_cache');
add_action('add_option_' . SETTINGS_OPTION, 'Soli\TV\soli_tv_flush_kiosk_cache');
add_action('update_option_' . SETTINGS_OPTION, 'Soli\TV\soli_tv_flush_kiosk_cache');
add_action('delete_option_' . SETTINGS_OPTION, 'Soli\TV\soli_tv_flush_kiosk_cache');
foreach (array('added_post_meta', 'updated_post_meta', 'deleted_post_meta') as $soli_tv_meta_hook) {
    add_action($soli_tv_meta_hook, 'Soli\TV\soli_tv_flush_kiosk_cache_on_meta', 10, 3);
}

function soli_tv_add_kiosk_route() {
    add_rewrite_rule('^' . KIOSK_PATH . '/?$', 'index.php?' . KIOSK_QUERY_VAR . '=1', 'top');

    // A rule added on init does nothing until the rules are rebuilt, and an
    // activation hook only fires on activation - not on a plugin update. So the
    // version is stored and one flush happens when it changes.
    if (get_option('soli_tv_rewrite_version') !== KIOSK_REWRITE_VERSION) {
        flush_rewrite_rules(false);
        update_option('soli_tv_rewrite_version', KIOSK_REWRITE_VERSION);
    }
}

/**
 * WordPress drops a non-public var from a rewrite match, so the rule's target
 * is set here, and only for a request that matched the rule.
 */
function soli_tv_mark_kiosk_request($wp) {
    if ($wp->matched_query === KIOSK_QUERY_VAR . '=1') {
        $wp->query_vars[KIOSK_QUERY_VAR] = 1;
    }
}

function soli_tv_flush_kiosk_cache() {
    delete_transient(KIOSK_CACHE_KEY);
}

function soli_tv_flush_kiosk_cache_on_meta($meta_id, $object_id, $meta_key) {
    if (is_string($meta_key) && strpos($meta_key, '_soli_tv_') === 0) {
        soli_tv_flush_kiosk_cache();
    }
}

function soli_tv_maybe_render_kiosk() {
    if (!get_query_var(KIOSK_QUERY_VAR)) {
        return;
    }

    // Nothing below calls wp_head() or a theme template on purpose. The
    // document is the whole point of the route.
    status_header(200);
    nocache_headers();
    header('Content-Type: text/html; charset=' . get_bloginfo('charset'));

    $preview = soli_tv_requested_preview();

    echo soli_tv_kiosk_document($preview ? soli_tv_preview_payload($preview[0], $preview[1]) : null);
    exit;
}

/**
 * The preview asked for, as `array( type, post id )`, or null.
 *
 * A preview shows a slide regardless of its switch, window or status, so it is
 * only honoured for someone who may edit posts.
 */
function soli_tv_requested_preview() {
    if (empty($_GET[KIOSK_PREVIEW_ARG]) || !current_user_can('edit_posts')) {
        return null;
    }

    $value = sanitize_key(wp_unslash($_GET[KIOSK_PREVIEW_ARG]));

    if (!preg_match('/^(message|event)-(\d+)$/', $value, $match)) {
        return null;
    }

    return array($match[1], (int) $match[2]);
}

/** The complete document for the screen; `$payload` replaces the cached one. */
function soli_tv_kiosk_document($payload = null) {
    $dir = SOLI_TV__PLUGIN_DIR_PATH . 'blocks/tv-settings/build/';
    $url = SOLI_TV__PLUGIN_DIR_URL . 'blocks/tv-settings/build/';

    if ($payload === null) {
        $payload = soli_tv_cached_kiosk_payload();
    }

    $asset = file_exists($dir . 'kiosk.asset.php')
        ? include $dir . 'kiosk.asset.php'
        : array('dependencies' => array(), 'version' => SOLI_TV__PLUGIN_VERSION);

    $version = isset($asset['version']) ? $asset['version'] : SOLI_TV__PLUGIN_VERSION;

    // Registered rather than written as a bare <script src>. The bundle keeps
    // wp-element and wp-i18n as externals - it expects `wp.element` to exist -
    // so a hand-written tag loaded the app with none of its dependencies and it
    // died on "Cannot read properties of undefined (reading 'element')".
    //
    // `do_items( handle )` prints exactly this handle and the chain it depends
    // on, unlike wp_print_footer_scripts(), which would also print whatever
    // every other active plugin queued for the footer of a page this document
    // is not.
    wp_register_style(
        'soli-tv-kiosk',
        $url . 'kiosk.css',
        array(),
        $version
    );

    wp_register_script(
        'soli-tv-kiosk',
        $url . 'kiosk.js',
        isset($asset['dependencies']) ? $asset['dependencies'] : array(),
        $version,
        true
    );

    wp_set_script_translations(
        'soli-tv-kiosk',
        'soli-tv',
        SOLI_TV__PLUGIN_DIR_PATH . 'languages'
    );

    wp_enqueue_style('soli-tv-kiosk');
    wp_enqueue_script('soli-tv-kiosk');

    ob_start();
    ?><!DOCTYPE html>
<html <?php language_attributes(); ?>>
<head>
<meta charset="<?php bloginfo('charset'); ?>">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title><?php echo esc_html(sprintf(
    /* translators: %s: site name. */
    __('%s op het scherm', 'soli-tv'),
    get_bloginfo('name')
)); ?></title>
<?php wp_styles()->do_items('soli-tv-kiosk'); ?>
<style>
html, body { margin: 0; padding: 0; overflow: hidden; background: #fff; cursor: none; }
</style>
</head>
<body class="soli-tv-kiosk">
<div id="soli-tv-kiosk"></div>
<script id="soli-tv-payload" type="application/json"><?php
    // wp_json_encode with the tag-unescaping flags off: this sits inside a
    // JSON script block, so a "</script>" in a message body must not be able
    // to close it.
    echo wp_json_encode($payload, JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_UNICODE);
?></script>
<?php wp_scripts()->do_items('soli-tv-kiosk'); ?>
</body>
</html>
<?php
    return ob_get_clean();
}

/**
 * The payload, reused for `KIOSK_CACHE_TTL` seconds.
 *
 * Saves flush it, but event dates are written by the event plugin without a
 * hook, so the short lifetime is what bounds how stale the agenda can be.
 */
function soli_tv_cached_kiosk_payload() {
    $payload = get_transient(KIOSK_CACHE_KEY);

    if (is_array($payload)) {
        return $payload;
    }

    $payload = soli_tv_kiosk_payload();
    set_transient(KIOSK_CACHE_KEY, $payload, KIOSK_CACHE_TTL);

    return $payload;
}

/**
 * Everything the screen needs, in the shape the slide components already read.
 *
 * Deliberately the same field names `slides-provider.js` produced, so the
 * slideshow components did not have to change when the data stopped coming
 * from `soli_tv/v1` and block attributes.
 */
function soli_tv_kiosk_payload() {
    $settings = wp_parse_args(
        (array) get_option(SETTINGS_OPTION, array()),
        SETTINGS_DEFAULT
    );

    return array(
        'delayMs'   => max(5, (int) $settings['delay']) * 1000,
        // Where the hall is pointed for the rest of the agenda. `/agenda/` is
        // the path every event plugin block defaults to. It follows the site it
        // runs on, so a staging screen names staging; filter it to send every
        // screen to the public site instead.
        'agendaUrl' => apply_filters('soli_tv_agenda_url', home_url('/agenda/')),
        'slides'    => soli_tv_interleave_slides(
            soli_tv_kiosk_messages(),
            soli_tv_kiosk_events($settings)
        ),
    );
}

/**
 * The events in their own order, with the messages spread between them.
 *
 * Appending one list to the other put every message at the head of the loop, so
 * a viewer who looked up mid-loop saw a run of announcements and then nothing
 * but agenda for the rest of it. The events keep their order, which is the
 * order the agenda panel prints, and each message takes a gap between two of
 * them.
 *
 * The gaps are even: with `m` messages the events are cut into `m + 1` runs of
 * roughly equal length. More messages than there is room for is not an error -
 * the gaps fill up in order and the remainder follows at the end.
 */
function soli_tv_interleave_slides($messages, $events) {
    if (!$messages || !$events) {
        return array_merge($events, $messages);
    }

    $total = count($events);
    $gaps = count($messages) + 1;
    $slides = array();
    $placed = 0;

    foreach ($events as $index => $event) {
        $slides[] = $event;

        // Every message whose share of the run has been passed goes here. It
        // is a while, not an if: a screen with two events and five messages
        // puts several of them in the same gap.
        while (
            $placed < count($messages)
            && ($placed + 1) * $total / $gaps <= $index + 1
        ) {
            $slides[] = $messages[$placed];
            $placed++;
        }
    }

    return array_merge($slides, array_slice($messages, $placed));
}

/** Published messages whose window covers today and which are not switched off. */
function soli_tv_kiosk_messages() {
    $today = substr(current_time('mysql'), 0, 10);

    $posts = get_posts(array(
        'post_type'      => 'soli_tv_message',
        'post_status'    => 'publish',
        'posts_per_page' => -1,
        'orderby'        => array('menu_order' => 'ASC', 'title' => 'ASC'),
    ));

    $slides = array();

    foreach ($posts as $post) {
        if (get_post_meta($post->ID, '_soli_tv_disabled', true)) {
            continue;
        }

        if (!soli_tv_window_covers_day(
            get_post_meta($post->ID, '_soli_tv_start', true),
            get_post_meta($post->ID, '_soli_tv_end', true),
            $today
        )) {
            continue;
        }

        $slides[] = soli_tv_message_slide($post);
    }

    return $slides;
}

function soli_tv_message_slide($post) {
    $image_id = (int) get_post_thumbnail_id($post->ID);

    return array(
        'id'         => $post->ID,
        'slide_type' => 'message',
        'type'       => get_post_meta($post->ID, '_soli_tv_layout', true) ?: 'img_text',
        'fit'        => get_post_meta($post->ID, '_soli_tv_fit', true) ?: 'cover',
        'title'      => $post->post_title,
        'content'    => apply_filters('the_content', $post->post_content),
        'img'        => $image_id ?: null,
        'imgUrl'     => $image_id ? wp_get_attachment_image_url($image_id, 'full') : null,
        'startDate'  => get_post_meta($post->ID, '_soli_tv_start', true),
        'endDate'    => get_post_meta($post->ID, '_soli_tv_end', true),
        'link'       => soli_tv_qr_link(get_post_meta($post->ID, '_soli_tv_link', true)),
    );
}

/** The link as an http(s) URL, or '' for anything else stored before the schema said so. */
function soli_tv_qr_link($link) {
    $link = trim((string) $link);

    if (!preg_match('#^https?://#i', $link)) {
        return '';
    }

    return esc_url_raw($link, array('http', 'https'));
}

/**
 * Whether a window covers `$day`, both bounds inclusive and whole days.
 *
 * The time part of a bound is deliberately ignored. "tot 11 september" means
 * the whole of the 11th, and the editor's `datetime-local` inputs always emit
 * some time - so a bound picked as a date came through as midnight and dropped
 * the message for that entire day, which is how a window ending today looked
 * exclusive.
 *
 * An empty or absent bound is open in that direction, so a message with no
 * window at all is always on. This is a PHP filter rather than a meta_query:
 * an absent bound has no meta row, so each side needed an OR of NOT EXISTS,
 * empty and the comparison - and the comparison itself was a string compare in
 * SQL, which cannot express "same day" without slicing the value first.
 */
function soli_tv_window_covers_day($start, $end, $day) {
    $from = substr((string) $start, 0, 10);
    $to   = substr((string) $end, 0, 10);

    if ($from !== '' && $from > $day) {
        return false;
    }

    if ($to !== '' && $to < $day) {
        return false;
    }

    return true;
}

/**
 * Upcoming events, when the event plugin is here.
 *
 * The dates come from that plugin's own table, because "upcoming" is a
 * comparison on a column it owns. Its `id` is a row in `event_dates` and its
 * `post_id` is the post - the switch lives on the post, so one switched-off
 * event removes all of its dates.
 */
function soli_tv_kiosk_events($settings) {
    $slides = array();

    foreach (soli_tv_event_rows() as $row) {
        if (
            !empty($settings['onlyConcerts'])
            && empty($row['is_concert'])
            && !get_post_meta($row['post_id'], '_soli_tv_override', true)
        ) {
            continue;
        }

        if (get_post_meta($row['post_id'], '_soli_tv_disabled', true)) {
            continue;
        }

        $slide = soli_tv_event_slide($row);

        if ($slide) {
            $slides[] = $slide;
        }
    }

    return $slides;
}

/**
 * Upcoming PUBLIC date rows of published events, earliest first.
 *
 * Without `$post_id` these are the first `KIOSK_EVENT_LIMIT` dates of the whole
 * agenda; with it, every upcoming date of that one event.
 */
function soli_tv_event_rows($post_id = 0) {
    global $wpdb;

    $table = $wpdb->prefix . 'event_dates';

    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) !== $table) {
        return array();
    }

    // The location name is a second table of the event plugin's, and a site can
    // have event_dates without it. Joining a missing table fails the whole
    // query, so the join is only added once it is known to be there.
    $locations = $wpdb->prefix . 'event_location';
    $has_locations = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $locations)) === $locations;

    $location_select = $has_locations
        ? ', l.name AS location_name, l.address AS location_address'
        : '';
    $location_join = $has_locations
        ? "LEFT JOIN {$locations} l ON l.id = d.location"
        : '';

    // The screen hangs in a public hall, so it shows PUBLIC dates and nothing
    // else - an option, a date awaiting approval or a private booking is not
    // for that audience. This is the same rule the event plugin applies to its
    // own iCal feed, and stricter than its REST endpoint, which widens what an
    // editor sees.
    //
    // Without a status column nothing says which dates are public, so the
    // screen shows none rather than all of them.
    $has_status = (bool) $wpdb->get_var($wpdb->prepare(
        "SHOW COLUMNS FROM {$table} LIKE %s",
        'status'
    ));

    if (!$has_status) {
        return array();
    }

    $post_clause = $post_id ? $wpdb->prepare(' AND d.post_id = %d', $post_id) : '';

    return $wpdb->get_results($wpdb->prepare(
        "SELECT d.id, d.post_id, d.start_date, d.end_date, d.rooms, d.is_concert{$location_select}
         FROM {$table} d
         INNER JOIN {$wpdb->posts} p ON p.ID = d.post_id
         {$location_join}
         WHERE p.post_status = 'publish'
           AND d.status = 'PUBLIC'
           AND d.start_date >= %s
           {$post_clause}
         ORDER BY d.start_date ASC
         LIMIT %d",
        current_time('mysql'),
        KIOSK_EVENT_LIMIT
    ), ARRAY_A);
}

/** One date row as an event slide, or null when its post is gone. */
function soli_tv_event_slide($row) {
    $post = get_post($row['post_id']);

    if (!$post) {
        return null;
    }

    $image_id = (int) get_post_thumbnail_id($post->ID);

    return array(
        'id'         => (int) $row['id'],
        'postId'     => (int) $row['post_id'],
        'slide_type' => 'event',
        'title'      => $post->post_title,
        'excerpt'    => $post->post_excerpt,
        'img'        => $image_id ?: null,
        'imgUrl'     => $image_id ? wp_get_attachment_image_url($image_id, 'full') : null,
        'startDate'  => $row['start_date'],
        'endDate'    => $row['end_date'],
        'rooms'      => $row['rooms'] ? json_decode($row['rooms'], true) : null,
        'location'        => isset($row['location_name']) ? $row['location_name'] : '',
        'locationAddress' => isset($row['location_address']) ? $row['location_address'] : '',
        'link'       => get_permalink($post),
    );
}

/**
 * The screen's payload with one slide marked as the preview.
 *
 * The slide is built whatever its switch, window or status says: the point is
 * to see it before it goes on. An event slide also shows the agenda panel, so
 * the previewed event joins the screen's own events in date order and the
 * panel reads as it would on the day.
 */
function soli_tv_preview_payload($type, $post_id) {
    $payload = soli_tv_kiosk_payload();
    $events = array_values(array_filter(
        $payload['slides'],
        function ($slide) {
            return $slide['slide_type'] === 'event';
        }
    ));
    $slide = null;

    if ($type === 'message') {
        $post = get_post($post_id);

        if ($post && $post->post_type === 'soli_tv_message') {
            $slide = soli_tv_message_slide($post);
        }

        $payload['slides'] = $slide ? array_merge(array($slide), $events) : $events;
    } else {
        $rows = soli_tv_event_rows($post_id);
        $slide = $rows ? soli_tv_event_slide($rows[0]) : null;

        if ($slide && !in_array($slide['id'], wp_list_pluck($events, 'id'), true)) {
            $events[] = $slide;
            usort($events, function ($a, $b) {
                return strcmp($a['startDate'], $b['startDate']);
            });
        }

        $payload['slides'] = $events;
    }

    $payload['preview'] = $slide ? array('type' => $type, 'id' => $slide['id']) : null;

    return $payload;
}
