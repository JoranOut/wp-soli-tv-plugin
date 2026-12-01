import qrcode from 'qrcode-generator';

/**
 * A QR code for `link` as an SVG data URL, built in the browser.
 *
 * Generated here rather than fetched so the screen keeps its QR codes without
 * internet and no outside service sees or decides what the hall scans.
 * Returns null for anything that is not an http(s) URL.
 */
export function qrDataUrl( link ) {
	let href;

	try {
		// Also percent-encodes non-ASCII: the encoder's byte mode keeps only
		// the low byte of each character.
		href = new URL( link ).href;
	} catch ( e ) {
		return null;
	}

	if ( ! /^https?:\/\//i.test( href ) ) {
		return null;
	}

	const code = qrcode( 0, 'M' );
	code.addData( href );
	code.make();

	const svg = code.createSvgTag( { cellSize: 1, margin: 0, scalable: true } );

	return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent( svg );
}
