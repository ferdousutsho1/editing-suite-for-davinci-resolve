'use strict';

// LottieFiles spike (2026-11-29): no search adapter. Open Shelf lists it under "Browse sites".
//
// Checked, with keyless GET requests only (nothing signed up for, no terms accepted):
//   https://lottiefiles.com/free-animations/api
//     Not an API page: it is the ordinary website search results for the keyword "api".
//   https://graphql.lottiefiles.com
//     Serves only the Altair GraphQL playground (HTML). The real GraphQL API needs an
//     account and an API key, and GET with a query string is not answered (404 on /graphql).
//   https://lottiefiles.com/api/search?q=cat
//     404: there is no public keyless search endpoint.
//   https://lottiefiles.com/page/license (Lottie Simple License)
//     Files may be used commercially, with attribution encouraged. It does not allow
//     collecting or compiling files from LottieFiles to replicate or develop a similar or
//     competing service, which a bulk search integration would come close to.
//
// So the only search needs an account/key and the terms are not clearly in our favour:
// browse-only. Files downloaded by hand from the site are Lottie JSON / .lottie, which
// Resolve imports as a 'Geometry' item with no FPS or frame count (a ranged append crashed
// it), so they are rendered to ProRes 4444 when they are added (controller ruling R6).

module.exports = {
  id: 'lottiefiles',
  browseOnly: true,
  name: 'LottieFiles',
  categories: ['sticker'],
  previewHosts: [],
};
