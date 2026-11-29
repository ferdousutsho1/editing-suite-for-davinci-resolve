'use strict';

// Runs inside lottie-render.html (see lottie-render.js). The main process calls
// lottieLoad(json) once, then lottieFrame(i) for each frame; each frame is drawn from the
// SVG renderer onto a transparent canvas and returned as a PNG data URL.
(function () {
  const stage = document.getElementById('stage');
  const canvas = document.getElementById('canvas');
  let anim = null;
  let width = 0;
  let height = 0;

  window.lottieLoad = function lottieLoad(json) {
    const data = JSON.parse(json);
    width = data.w;
    height = data.h;
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    canvas.width = width;
    canvas.height = height;
    // eslint-disable-next-line no-undef
    anim = lottie.loadAnimation({
      container: stage, renderer: 'svg', loop: false, autoplay: false, animationData: data,
    });
    return new Promise((resolve) => {
      const done = () => resolve(Math.round(anim.totalFrames));
      if (anim.isLoaded) done();
      else anim.addEventListener('DOMLoaded', done);
    });
  };

  window.lottieFrame = function lottieFrame(frame) {
    anim.goToAndStop(frame, true);
    const svg = stage.querySelector('svg').cloneNode(true);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    const xml = new XMLSerializer().serializeToString(svg);
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('frame failed'));
      };
      img.src = url;
    });
  };
}());
