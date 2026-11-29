'use strict';

// Works both as a CommonJS module (main process, tests, core/library.js) and as a plain
// browser <script> (the renderer): when `module` is undefined it attaches
// globalThis.OpenShelfLicence instead. Same pattern as core/timeline-math.js.
// No require() and no Node-only APIs.
(function () {
  const CC_BASE = 'https://creativecommons.org';
  const DEFAULT_VERSION = '4.0';

  // Fixed (non-Creative-Commons) licences. `unknown` is the fallback for anything unclear.
  const NAMED = {
    pexels: ['Pexels License', 'https://www.pexels.com/license/', false, true, true],
    pixabay: ['Pixabay Content License', 'https://pixabay.com/service/license-summary/', false, true, true],
    'lottie-simple': ['Lottie Simple License', 'https://lottiefiles.com/page/license', false, true, true],
    giphy: ['GIPHY (non-commercial only)', 'https://support.giphy.com/hc/en-us/articles/360020027752', false, false, false],
    tenor: ['Tenor (non-commercial only)', 'https://tenor.com/legal-terms', false, false, false],
    nasa: ['NASA media (public domain, see guidelines)', 'https://www.nasa.gov/nasa-brand-center/images-and-media/', false, true, true],
    unknown: ['Licence unclear', '', false, false, false],
  };

  function named(code) {
    const row = Object.prototype.hasOwnProperty.call(NAMED, code) ? NAMED[code] : NAMED.unknown;
    const key = row === NAMED.unknown ? 'unknown' : code;
    return {
      code: key, name: row[0], url: row[1],
      creditRequired: row[2], commercialOk: row[3], derivativesOk: row[4],
    };
  }

  // Creative Commons licence types: [display name, creditRequired, commercialOk, derivativesOk].
  const CC_TYPES = {
    by: ['BY', true, true, true],
    'by-sa': ['BY-SA', true, true, true],
    'by-nc': ['BY-NC', true, false, true],
    'by-nd': ['BY-ND', true, true, false],
    'by-nc-sa': ['BY-NC-SA', true, false, true],
    'by-nc-nd': ['BY-NC-ND', true, false, false],
    'sampling+': ['Sampling+', true, true, true],
    'nc-sampling+': ['NC-Sampling+', true, false, true],
  };

  function ccLicence(type, version) {
    const t = CC_TYPES[type];
    const v = version || (type.includes('sampling+') ? '1.0' : DEFAULT_VERSION);
    return {
      code: 'cc-' + type,
      name: type.includes('sampling+') ? 'CC ' + t[0] : `CC ${t[0]} ${v}`,
      url: `${CC_BASE}/licenses/${type}/${v}/`,
      creditRequired: t[1], commercialOk: t[2], derivativesOk: t[3],
    };
  }

  const PUBLIC_DOMAIN = {
    cc0: { code: 'cc0', name: 'CC0 1.0 Universal', url: `${CC_BASE}/publicdomain/zero/1.0/` },
    pdm: { code: 'pdm', name: 'Public Domain Mark 1.0', url: `${CC_BASE}/publicdomain/mark/1.0/` },
  };
  function publicDomain(code) {
    return Object.assign({ creditRequired: false, commercialOk: true, derivativesOk: true }, PUBLIC_DOMAIN[code]);
  }

  // A Creative Commons licence from a creativecommons.org URL or an Openverse code
  // (cc0, pdm, by, by-sa, by-nc, by-nd, by-nc-sa, by-nc-nd, sampling+, nc-sampling+).
  // Anything else is `unknown`.
  function fromCc(urlOrCode, version) {
    if (typeof urlOrCode !== 'string') return named('unknown');
    const s = urlOrCode.trim().toLowerCase();
    if (s === 'cc0' || s === 'pdm') return publicDomain(s);
    if (Object.prototype.hasOwnProperty.call(CC_TYPES, s)) return ccLicence(s, version);

    const m = /creativecommons\.org\/(licenses|publicdomain)\/([a-z+-]+)(?:\/(\d+(?:\.\d+)?))?/.exec(s);
    if (!m) return named('unknown');
    if (m[1] === 'publicdomain') {
      if (m[2] === 'zero') return publicDomain('cc0');
      if (m[2] === 'mark') return publicDomain('pdm');
      return named('unknown');
    }
    if (!Object.prototype.hasOwnProperty.call(CC_TYPES, m[2])) return named('unknown');
    return ccLicence(m[2], m[3] || version);
  }

  // {badge, label}. `nc` covers non-commercial, no-derivatives (and so Standard YouTube)
  // and unknown licences; `credit` means credit required; `free` needs nothing.
  function classify(licence) {
    const l = licence || {};
    if (l.code === 'unknown') return { badge: 'nc', label: 'Licence unclear' };
    if (!l.commercialOk) return { badge: 'nc', label: 'Non-commercial only' };
    if (!l.derivativesOk) return { badge: 'nc', label: 'No changes allowed' };
    if (l.creditRequired) return { badge: 'credit', label: 'Credit required' };
    return { badge: 'free', label: 'No credit needed' };
  }

  // `"Title" by Creator (Source) — Licence name url`, empty parts dropped. '' when the
  // licence needs no credit. The badge does not matter: CC BY-NC still gets a line.
  function creditLine({ title, creator, sourceName, licence } = {}) {
    if (!licence || !licence.creditRequired) return '';
    const head = [];
    if (title) head.push(`"${title}"`);
    if (creator) head.push(`by ${creator}`);
    if (sourceName) head.push(`(${sourceName})`);
    const tail = [licence.name, licence.url].filter(Boolean).join(' ');
    return [head.join(' '), tail].filter(Boolean).join(' \u2014 ');
  }

  // The timeline marker for an item. nc and credit markers are forced on; free ones follow
  // the user's credit-marker setting.
  function markerFor({ licence, creditMarker } = {}) {
    const { badge } = classify(licence);
    if (badge === 'nc') return { color: 'Red', forced: true };
    if (badge === 'credit') return { color: 'Yellow', forced: true };
    return creditMarker && creditMarker.enabled ? { color: creditMarker.color, forced: false } : null;
  }

  // Marker/comment note: Licence · Creator · Source URL · Credit line, empty parts skipped.
  function noteFor(entry) {
    const e = entry || {};
    const l = e.licence || {};
    return [l.name, e.creator, e.sourceUrl, l.creditLine].filter(Boolean).join(' \u00b7 ');
  }

  var api = { fromCc, named, classify, creditLine, markerFor, noteFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.OpenShelfLicence = api;
})();
