'use strict';

// The registry: every adapter, in the order their results are interleaved.
module.exports = [
  require('./pexels'),
  require('./pixabay'),
  require('./openverse'),
  require('./wikimedia'),
  require('./freesound'),
  require('./nasa'),
  require('./archive'),
  require('./ccmixter'),
  require('./jamendo'),
  require('./giphy'),
  require('./lottiefiles'),
];
