const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
const scenes = [...document.querySelectorAll('.scene-visual')].map(visual => {
  const section = visual.parentElement;
  return {
    visual,
    section,
    video: visual.querySelector('video[data-scroll-src]'),
    cue: section.querySelector('[data-scroll-cue]'),
  };
});
let frame = 0;

function draw() {
  frame = 0;
  const viewport = window.innerHeight;
  for (const { visual, section, video } of scenes) {
    const bounds = section.getBoundingClientRect();
    if (video && section.classList.contains('has-scroll-video')) {
      if (video.seeking || video.readyState < 2) continue;
      const distance = bounds.height - visual.offsetHeight;
      const progress = Math.max(0, Math.min(1, -bounds.top / Math.max(1, distance)));
      const target = progress * Math.max(0, video.duration - 1 / 30);
      if (Math.abs(video.currentTime - target) > 1 / 60) video.currentTime = target;
      continue;
    }
    if (bounds.bottom < 0 || bounds.top > viewport) continue;
    const progress = (viewport - bounds.top) / (viewport + bounds.height);
    visual.style.setProperty('--drift', `${((progress - 0.5) * 12).toFixed(2)}%`);
  }
}

function schedule() {
  if (!motion.matches && !frame) frame = requestAnimationFrame(draw);
}

function resetMotion() {
  if (motion.matches) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  for (const { visual, section, video, cue } of scenes) {
    if (motion.matches) {
      if (cue) cue.hidden = true;
      visual.style.removeProperty('--drift');
      section.classList.remove('has-scroll-video');
      if (video) {
        video.classList.remove('is-ready');
        video.removeAttribute('src');
        video.load();
      }
    } else if (video && !video.hasAttribute('src')) {
      video.src = video.dataset.scrollSrc;
    }
  }
  schedule();
}

for (const { section, visual, video, cue } of scenes) {
  if (!video) continue;
  cue?.addEventListener('click', () => {
    const distance = section.offsetHeight - visual.offsetHeight;
    const top = window.scrollY + section.getBoundingClientRect().top;
    window.scrollTo({ top: top + distance * 0.78, behavior: 'smooth' });
  });
  video.addEventListener('loadeddata', () => {
    if (motion.matches || !Number.isFinite(video.duration)) return;
    section.classList.add('has-scroll-video');
    video.classList.add('is-ready');
    if (cue) cue.hidden = false;
    schedule();
  });
  video.addEventListener('seeked', schedule);
  video.addEventListener('error', () => {
    if (cue) cue.hidden = true;
    section.classList.remove('has-scroll-video');
    video.classList.remove('is-ready');
    schedule();
  });
}

motion.addEventListener('change', resetMotion);
window.addEventListener('resize', schedule);
window.addEventListener('scroll', schedule, { passive: true });
resetMotion();
