'use strict';

// The licence of a YouTube video, from yt-dlp's `license` field. YouTube has two:
// Creative Commons Attribution (reuse allowed) and the Standard YouTube License.
// Anything that doesn't say Creative Commons (including a missing field) is Standard.
// Returns a fresh Licence object (core/library.js entries store it as `licence`).
function youtubeLicence(license) {
  if (typeof license === 'string' && license.includes('Creative Commons')) {
    return {
      code: 'youtube-cc-by',
      name: 'Creative Commons Attribution (YouTube)',
      url: 'https://creativecommons.org/licenses/by/3.0/',
      creditRequired: true,
      commercialOk: true,
      derivativesOk: true,
    };
  }
  return {
    code: 'youtube-standard',
    name: 'Standard YouTube License',
    url: 'https://www.youtube.com/static?template=terms',
    creditRequired: false,
    commercialOk: false,
    derivativesOk: false,
  };
}

module.exports = { youtubeLicence };
