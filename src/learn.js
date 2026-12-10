// Beginner layer: live "what am I looking at?" labels, a guided tour, a "things to try" checklist,
// and a cinematic auto-camera. Everything here only reads the sim's stats; it never changes the science.
import { css } from './palette.js';

const tolOf = (res) => 0.5 * Math.pow(Math.sqrt(10), res);
const fmtX = (v) => v >= 100 ? `${Math.round(v)}×` : v >= 10 ? `${v.toFixed(0)}×` : `${v.toFixed(1)}×`;
const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('superbug.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('superbug.' + k, JSON.stringify(v)); } catch {} },
};

export function createLearn(G) {
  // G: { sim, cam, toScreen, flyTo, fit, hotspot, day, exp(), toast, wave(x, y, col, r), setFollow, W(), H() }

  // ================= live labels =================
  let notes = [];
  let labelsOn = store.get('labels', null);
  const firstVisit = labelsOn === null;
  if (firstVisit) labelsOn = true; // newcomers start with the labels on
  const labelBtn = () => {};

  function drugAt(x, y) {
    const s = G.sim, f = 2;
    const i = Math.max(0, Math.min(s.fH - 1, Math.floor(y / f))) * s.fW + Math.max(0, Math.min(s.fW - 1, Math.floor(x / f)));
    return s.drugCPU[i] || 0;
  }
  const doseName = (d) => d >= 700 ? '1000×' : d >= 70 ? '100×' : d >= 7 ? '10×' : d >= 0.7 ? '1×' : `${d.toFixed(1)}×`;

  // turn the latest stats into a handful of labelled points of interest
  function computeNotes(s) {
    const out = [], sim = G.sim, n = s.hist.length, bw = sim.W / n, H = sim.H;
    let top = 0;
    for (let r = 15; r >= 0; r--) if (s.res[r] >= 25) { top = r; break; }
    const occ = s.hist.map((c) => c > 120);
    // contiguous occupied stretches along the plate -> fronts at their open ends
    const segs = [];
    for (let i = 0; i < n; i++) {
      if (!occ[i]) continue;
      let j = i; while (j + 1 < n && occ[j + 1]) j++;
      segs.push([i, j]); i = j;
    }
    for (const [a, b] of segs) {
      for (const dir of [-1, 1]) {
        const edge = dir > 0 ? b : a;
        if ((dir > 0 && b === n - 1) || (dir < 0 && a === 0)) continue;
        const x = (dir > 0 ? edge + 1 : edge) * bw;
        // probe the dose just ahead of the front, at a few heights
        let ahead = 0;
        for (const fy of [0.25, 0.5, 0.75]) ahead = Math.max(ahead, drugAt(x + dir * bw * 0.7, H * fy));
        const blocked = ahead > tolOf(top) * 1.02 && ahead > 0.3;
        const px = x - dir * bw * 0.35;
        if (ahead > 1e8) continue; // the glass divider in 'Finish the course'
        if (blocked) out.push({ x: px, y: H * 0.5, dir, kind: 'wall', col: '#ff6a8a',
          title: `Stuck at a ${doseName(ahead)} wall`,
          text: 'Antibiotic ahead kills any cell that swims in (the red flashes). The colony is waiting for a lucky mutant.' });
        else out.push({ x: px, y: H * 0.5, dir, kind: 'front', col: '#5ff2d5',
          title: 'Growth front',
          text: 'Fresh food ahead, so cells here grow and split fastest. Most new mutations are born right here.' });
      }
      if (b - a >= 5) {
        const mid = ((a + b + 1) / 2) * bw;
        out.push({ x: mid, y: H * 0.72, kind: 'starve', col: '#8aa0b2',
          title: 'Food eaten up',
          text: 'Everything here has been eaten. These cells stop growing and fade: they are alive but starving.' });
      }
    }
    // the toughest mutants with a real foothold
    for (let r = top; r >= 1 && r >= top - 1; r--) {
      const h = G.hotspot(r);
      if (!h || h.r !== r) continue;
      out.push({ x: h.x, y: h.y, kind: 'mutant', col: css(r), r,
        title: `Mutants: survive ${fmtX(tolOf(r))}`,
        text: r === top ? 'The toughest family on the plate. A copying mistake in their DNA lets them live where their parents die.'
          : 'An older, weaker mutant family. Its descendants may keep evolving.' });
      break;
    }
    if (!segs.length && s.alive > 0) {
      const h = G.hotspot(0);
      if (h) out.push({ x: h.x, y: h.y, kind: 'colony', col: '#cfe9ff', title: 'A tiny colony', text: 'A few bacteria. Each one grows longer, then splits in two.' });
    }
    // keep fronts from piling on top of each other: max 5
    return out.slice(0, 5);
  }

  function drawLabels(ctx, uiTop) {
    if (!labelsOn || cine.on || tour.on) return;
    const W = G.W(), H = G.H(), t = performance.now() / 1000;
    const placed = [], small = W < 700;
    ctx.save();
    for (const [k, nt] of (small ? notes.slice(0, 3) : notes).entries()) {
      const [sx, sy] = G.toScreen(nt.x, nt.y);
      if (sx < 20 || sx > W - 20 || sy < uiTop || sy > H - 100) continue;
      // label box: above the point, alternate sides; nudge down if it would collide
      ctx.font = '600 12px "Space Grotesk", sans-serif';
      const bw = small ? ctx.measureText(nt.title).width + 22 : 236, bh = small ? 26 : 72;
      let bx = sx + (k % 2 ? 26 : -26 - bw), by = sy - (small ? 50 : 92);
      bx = Math.max(12, Math.min(W - bw - 12, bx));
      for (const p of placed) if (Math.abs(p.x - bx) < bw && Math.abs(p.y - by) < bh + 6) by = p.y + bh + 8;
      const pTop = Math.min(G.toScreen(0, 0)[1], G.toScreen(G.sim.W, G.sim.H)[1]);
      by = Math.max(Math.max(uiTop, pTop + 6), Math.min(H - 110 - bh, by));
      placed.push({ x: bx, y: by });
      // pulsing target
      const pulse = (t * 0.8 + k * 0.23) % 1;
      ctx.strokeStyle = nt.col; ctx.globalAlpha = 1 - pulse; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(sx, sy, 6 + pulse * 18, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1; ctx.fillStyle = nt.col;
      ctx.beginPath(); ctx.arc(sx, sy, 3.5, 0, Math.PI * 2); ctx.fill();
      // leader line
      const lx = Math.max(bx + 12, Math.min(bx + bw - 12, sx)), ly = by + bh < sy ? by + bh : by;
      ctx.strokeStyle = nt.col; ctx.globalAlpha = 0.6; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(lx, ly); ctx.stroke();
      ctx.globalAlpha = 1;
      // box
      ctx.fillStyle = 'rgba(8,11,16,.86)';
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 10); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.stroke();
      ctx.fillStyle = nt.col; ctx.fillRect(bx, by + (small ? 6 : 10), 2.5, bh - (small ? 12 : 20));
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = `600 ${small ? 12 : 12.5}px "Space Grotesk", sans-serif`; ctx.fillStyle = '#eef6fb';
      ctx.fillText(nt.title, bx + 12, by + (small ? 6 : 8));
      if (small) continue;
      ctx.font = '400 11px "Space Grotesk", sans-serif'; ctx.fillStyle = '#9fb0bd';
      wrap(ctx, nt.text, bx + 12, by + 25, bw - 22, 14, 3);
    }
    ctx.restore();
  }
  function wrap(ctx, text, x, y, maxW, lh, maxLines) {
    const words = text.split(' '); let line = '', n = 0;
    for (let i = 0; i < words.length; i++) {
      const test = line ? line + ' ' + words[i] : words[i];
      if (ctx.measureText(test).width > maxW && line) {
        if (n === maxLines - 1) { while (ctx.measureText(line + '…').width > maxW) line = line.slice(0, -1); ctx.fillText(line + '…', x, y + n * lh); return; }
        ctx.fillText(line, x, y + n * lh); n++; line = words[i];
      } else line = test;
    }
    ctx.fillText(line, x, y + n * lh);
  }
  function setLabels(on) {
    labelsOn = on; store.set('labels', on); labelBtn(); $('lpLabels')?.classList.toggle('on', on);
    if (on) quest('labels');
  }

  // ================= things to try =================
  const QUESTS = [
    { id: 'mutant', text: 'Spot the first mutant', lesson: 'Mutations are random copying mistakes. Most do nothing; a rare few help.' },
    { id: 'inspect', text: 'Click a bacterium to see its family', lesson: 'Every mutant carries its whole history: a chain of lucky mistakes.' },
    { id: 'labels', text: 'Turn on the labels (E)', lesson: 'Labels point at what is happening right now. Turn them off any time.' },
    { id: 'question', text: 'Ask a question (What\'s this?)', lesson: 'Every question has a "Show me" button that flies you to the answer.' },
    { id: 'look', text: 'Try a different look (L)', lesson: 'Same bacteria, same maths: only the way the GPU paints them changes.' },
    { id: 'lens', text: 'Look through the microscope (Z)', lesson: 'Up close you can see every rod-shaped cell, and the red ones dying.' },
    { id: 'paint', text: 'Paint antibiotic in front of the colony', lesson: 'Strong, complete doses stop them. Weak ones only stop the weak cells.' },
    { id: 'follow', text: 'Follow the toughest mutants (T)', lesson: 'The toughest cells are usually right at the front, where the food is.' },
    { id: 'cine', text: 'Watch it like a film (C)', lesson: 'Sit back: the camera tours the action and explains it.' },
    { id: 'course', text: 'Run "Finish the course"', lesson: 'Stopping antibiotics early leaves the toughest survivors alive, with all the food to themselves.' },
    { id: 'band1000', text: 'See them conquer 1000×', lesson: 'A thousand times the deadly dose, beaten by mutation and selection alone.' },
    { id: 'win', text: 'Win challenge level 1', lesson: 'You did what doctors try to do: stop resistance before it starts.' },
  ];
  let done = new Set(store.get('quests', []));
  let questsOpen = store.get('questsOpen', true);
  function quest(id) {
    if (done.has(id)) return;
    const q = QUESTS.find((x) => x.id === id); if (!q) return;
    done.add(id); store.set('quests', [...done]);
    G.toast(`<b>✓ ${q.text}</b> &nbsp;${q.lesson}`, '#c9ff6a');
    renderQuests(id);
  }
  function renderQuests(justDone) {
    const el = $('quests'); if (!el) return;
    const left = QUESTS.filter((q) => !done.has(q.id));
    const show = [...(justDone ? QUESTS.filter((q) => q.id === justDone) : []), ...left].slice(0, 4);
    $('qCount').textContent = `${done.size}/${QUESTS.length}`;
    $('qBar').style.width = (done.size / QUESTS.length * 100) + '%';
    $('qList').innerHTML = left.length || justDone
      ? show.map((q) => `<li class="${done.has(q.id) ? 'done' : ''}"><i></i>${q.text}</li>`).join('')
      : '<li class="done"><i></i>All done. You are officially a microbiologist.</li>';
    el.classList.toggle('closed', !questsOpen);
    if (justDone) { el.classList.remove('ping'); void el.offsetWidth; el.classList.add('ping'); }
  }
  $('qHead').onclick = () => { questsOpen = !questsOpen; store.set('questsOpen', questsOpen); renderQuests(); };
  $('qReset').onclick = (e) => { e.stopPropagation(); done = new Set(); store.set('quests', []); renderQuests(); };

  // ================= guided tour =================
  const tour = { on: false, i: 0 };
  const plateRect = () => {
    const a = G.toScreen(0, 0), b = G.toScreen(G.sim.W, G.sim.H);
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
  };
  const elRect = (sel) => () => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && r.width ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };
  const legendHTML = '<span class="tLegend">' + [[0, 'normal'], [1, '1×'], [3, '10×'], [5, '100×'], [7, '1000×']].map(([r, n]) => `<span><i style="background:${css(r)}"></i>${n}</span>`).join('') + '</span>';
  const STEPS = [
    { title: 'This is a petri dish', text: 'You are looking down at a long dish of <b>agar</b>: jelly full of food. Bacteria live on it, eat the food, grow, and split in two.', rect: plateRect, cam: () => G.fit() },
    { title: 'The stripes are antibiotic', text: 'Each stripe has more antibiotic than the last. <b>1×</b> is just enough to kill normal bacteria. <b>1000×</b> is a thousand times that. The numbers above the dish label each stripe.', rect: () => { const p = plateRect(); return { x: p.x, y: p.y - 30, w: p.w, h: 34 }; }, cam: () => G.fit() },
    { title: 'Meet the bacteria', text: 'Every glowing rod is <b>one bacterium</b>, simulated on its own. Bright ones are growing. When one gets long enough it splits in two. Red flashes are cells dying in antibiotic. A tiny <b>star</b> is a mutation happening, right where it happens.', rect: () => ({ x: G.W() / 2 - 300, y: G.H() / 2 - 200, w: 600, h: 300 }), cam: () => { const h = notes.find((n) => n.kind === 'wall' || n.kind === 'front') || G.hotspot(0) || { x: 60, y: G.sim.H / 2 }; G.flyTo(h.x + (h.dir || 0) * 12, h.y + 18, 9); } },
    { title: 'Colour = how tough they are', text: `When a cell splits it copies its DNA, and once in a while makes a <b>mistake</b> (a mutation). Rarely, the mistake lets it survive more antibiotic. Colour shows how much it survives: ${legendHTML}`, rect: elRect('#stats .stat.big'), cam: () => G.fit() },
    { title: 'The family tree', text: 'Each coloured band is a <b>family</b>: all the descendants of one mutant. Thicker means more of them. New families sprout inside old ones as mutations pile up. Hover it to see who is who.', rect: elRect('#stats .chart') },
    { title: 'Your hands in the lab', text: 'Paint antibiotic, wash it away, add food, drop new bacteria, or cut with the scalpel. With the arrow tool, <b>click any bacterium</b> to see its family history.', rect: elRect('#tools') },
    { title: 'Time', text: 'A day passes in a few seconds. Pause, or speed it up to 16×. The real experiment took 11 days; here it takes a few minutes.', rect: elRect('#dock .group') },
    { title: 'Lost? Click here', text: 'This button has plain answers to common questions (each with a <b>Show me</b>), live labels that point at what is happening (<b>E</b>), and a cinematic mode to just sit back and watch (<b>C</b>). The checklist on the right has more to try.', rect: elRect('#explainBtn') },
  ];
  function startTour() {
    tour.on = true; tour.i = 0; G.setFollow(false);
    document.body.classList.add('touring');
    $('tour').classList.remove('hidden');
    showStep();
  }
  function endTour() {
    tour.on = false; store.set('toured', true);
    document.body.classList.remove('touring');
    $('tour').classList.add('hidden');
    G.fit();
  }
  function showStep() {
    const s = STEPS[tour.i];
    s.cam?.();
    $('tStep').textContent = `${tour.i + 1} / ${STEPS.length}`;
    $('tTitle').textContent = s.title;
    $('tText').innerHTML = s.text;
    $('tBack').disabled = tour.i === 0;
    $('tNext').textContent = tour.i === STEPS.length - 1 ? 'Got it' : 'Next';
    $('tDots').innerHTML = STEPS.map((_, i) => `<i class="${i === tour.i ? 'on' : ''}"></i>`).join('');
  }
  $('tNext').onclick = () => { if (tour.i >= STEPS.length - 1) endTour(); else { tour.i++; showStep(); } };
  $('tBack').onclick = () => { if (tour.i > 0) { tour.i--; showStep(); } };
  $('tSkip').onclick = endTour;
  // the spotlight follows its target every frame (the camera is still flying)
  function updateTour() {
    if (!tour.on) return;
    const r = STEPS[tour.i].rect?.();
    const spot = $('tSpot'), card = $('tCard');
    if (!r) { spot.style.opacity = 0; return; }
    const pad = 8;
    Object.assign(spot.style, { opacity: 1, left: r.x - pad + 'px', top: r.y - pad + 'px', width: r.w + pad * 2 + 'px', height: r.h + pad * 2 + 'px' });
    // card: below the target if there's room, else above, else centred
    const cw = card.offsetWidth, chh = card.offsetHeight, W = G.W(), H = G.H();
    let x = r.x + r.w / 2 - cw / 2, y = r.y + r.h + 22;
    if (y + chh > H - 16) y = r.y - chh - 22;
    if (y < 16) { y = H / 2 - chh / 2; x = r.x + r.w + 24 + cw < W ? r.x + r.w + 24 : Math.max(16, r.x - cw - 24); }
    card.style.left = Math.max(16, Math.min(W - cw - 16, x)) + 'px';
    card.style.top = Math.max(16, Math.min(H - chh - 16, y)) + 'px';
  }

  // ================= cinematic mode =================
  const cine = { on: false, next: 0, shot: -1, note: null };
  function setCine(on) {
    cine.on = on; cine.next = 0;
    document.body.classList.toggle('cine', on);
    $('cineBtn')?.classList.toggle('on', on);
    if (on) { G.setFollow(false); quest('cine'); } else { G.fit(); $('cineCap').classList.remove('show'); }
  }
  function updateCine(now) {
    if (!cine.on) return;
    const sim = G.sim;
    // slow drift between cuts
    G.cam.tx += Math.sin(now / 4000) * 0.02 / Math.max(0.2, G.cam.scale);
    if (now < cine.next) return;
    cine.next = now + 7500;
    cine.shot++;
    // action first: fronts and walls (bright growth + red deaths) come up twice as often
    const pool = [...notes.filter((n) => n.kind !== 'starve'), ...notes.filter((n) => n.kind === 'front' || n.kind === 'wall'), ...notes.filter((n) => n.kind === 'starve')];
    let title, text, col = '#5ff2d5';
    if (cine.shot % 4 === 0 || !pool.length) {
      G.fit();
      title = `Day ${G.day().toFixed(1)}`;
      text = `${G.exp().name}: ${(sim.stats?.alive ?? 0).toLocaleString()} bacteria, every one simulated on its own.`;
    } else {
      const nt = pool[(cine.shot * 7) % pool.length];
      G.flyTo(nt.x + (nt.dir || 0) * 10 + (Math.random() - 0.5) * 20, nt.y + (Math.random() - 0.5) * 40, { mutant: 5, front: 6 + Math.random() * 3, wall: 5 + Math.random() * 2, starve: 3.5 }[nt.kind] ?? 4);
      title = nt.title; text = nt.text; col = nt.col;
    }
    const cap = $('cineCap');
    cap.classList.remove('show');
    setTimeout(() => {
      $('cTitle').textContent = title; $('cTitle').style.color = col; $('cText').textContent = text;
      cap.classList.add('show');
    }, 500);
  }

  // ================= questions =================
  const near = (kinds) => notes.find((n) => kinds.includes(n.kind));
  const QUESTIONS = [
    { q: 'Why do the bacteria stop at a stripe?', a: 'The antibiotic kills any cell that can\'t handle that dose. The colony grows right up to the edge, and every cell that swims in dies (the red flashes). It waits there until, by luck, a mutant appears that can survive.',
      show: () => { const n = near(['wall', 'front']); if (n) G.flyTo(n.x + (n.dir || 0) * 10, n.y, 8); } },
    { q: 'Where do mutants come from?', a: 'Every time a cell splits in two it copies its DNA, and once in a while the copy has a mistake. Almost all mistakes are useless, but a rare one lets the cell survive more antibiotic. <b>Each little star on the plate is one of those mistakes, right as it happens.</b>',
      show: () => { const n = near(['front', 'wall']); if (n) G.flyTo(n.x, n.y, 5); } },
    { q: 'Why are the toughest cells at the front?', a: 'Behind the front all the food is gone, so nothing grows and nothing new happens. Mutations only happen when cells divide, and cells only divide where there is food. So evolution happens at the edge.',
      show: () => { const n = near(['mutant']); if (n) G.flyTo(n.x, n.y, 6); } },
    { q: 'Is being tough free?', a: 'No. Resistance mutations usually change something the cell needs, so tough cells grow a little slower. Where there is no antibiotic, normal bacteria win. Switch the colour to <b>Growth</b> to see who is growing fastest.',
      show: () => G.setColorMode(2) },
    { q: 'Why does a weak dose make things worse?', a: 'A weak dose kills only the weakest bacteria and leaves the slightly tougher ones with all the food. That is why doctors tell you to <b>finish the course</b>. Watch it happen in the "Finish the course" experiment.',
      show: () => G.startExp('course') },
    { q: 'What does 1000× mean?', a: '<b>1×</b> is the smallest dose that kills normal bacteria (scientists call it the MIC, the minimum inhibitory concentration). <b>1000×</b> is a thousand times that much.' },
    { q: 'Is this real?', a: 'The experiment is. In 2016 Harvard scientists grew <i>E. coli</i> on a 2-foot plate like this one, and the bacteria reached 1000× in about 11 days (<a href="https://www.science.org/doi/10.1126/science.aag0822" target="_blank" rel="noopener">Baym et al., Science</a>). This simulation is a simplified model, but it usually gets there in 10 to 13 days, with nothing scripted.' },
    { q: 'Why should I care?', a: 'Drug-resistant infections were directly responsible for about <b>1.14 million deaths in 2021</b>, and that is expected to keep rising (<a href="https://doi.org/10.1016/S0140-6736(24)01867-1" target="_blank" rel="noopener">GRAM, The Lancet 2024</a>). Every unneeded or unfinished course of antibiotics gives bacteria another chance to do exactly what you are watching.' },
  ];
  $('faq').innerHTML = QUESTIONS.map((x, i) => `<div class="faq" data-i="${i}"><button>${x.q}</button><div class="ans">${x.a}${x.show ? '<br><button class="show">Show me</button>' : ''}</div></div>`).join('');
  $('faq').querySelectorAll('.faq').forEach((el) => {
    el.querySelector('button').onclick = () => { const o = el.classList.contains('open'); $('faq').querySelectorAll('.faq').forEach((x) => x.classList.remove('open')); el.classList.toggle('open', !o); };
    const sh = el.querySelector('.show');
    if (sh) sh.onclick = () => { G.setFollow(false); QUESTIONS[+el.dataset.i].show(); $('learnPop').classList.add('hidden'); quest('question'); };
  });
  const lpSync = () => $('lpLabels').classList.toggle('on', labelsOn);
  $('lpLabels').onclick = () => { setLabels(!labelsOn); lpSync(); };
  $('lpTour').onclick = () => { $('learnPop').classList.add('hidden'); startTour(); };
  $('lpCine').onclick = () => { $('learnPop').classList.add('hidden'); setCine(true); };
  lpSync();

  // ================= wiring =================
  function onStats(s) {
    notes = computeNotes(s);
  }
  labelBtn();
  renderQuests();
  return {
    onStats, drawLabels, updateTour, updateCine, quest, startTour, setLabels, setCine,
    get labels() { return labelsOn; }, get cine() { return cine.on; }, get touring() { return tour.on; },
    endTour, firstVisit, get toured() { return store.get('toured', false); }, notes: () => notes,
  };
}
