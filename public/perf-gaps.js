// Courbes de performance (ordinateur et mobile) : périodes où rien n'était investi.
// Elles sont retirées de l'axe des dates (timeAxis, src/patrimoine-ledger.js) et montrées par une
// bande étroite avec leur durée. Textes partagés par les deux versions.

/** « 12 jours », « 6 mois ». */
export function gapLength(days, tr) {
  if (days < 60) return tr(`${days} days`, `${days} jours`);
  const months = Math.round(days / 30.44);
  return tr(`${months} months`, `${months} mois`);
}

/**
 * Phrases sous la courbe : période non investie, ligne vendue, rendement et gain de signes contraires.
 * r : résultat de performance() ; axis : résultat de timeAxis() ; day(date) : date lisible ;
 * fmtPct, fmtEuro : montants déjà masqués si besoin. Renvoie une liste de textes (sans HTML).
 */
export function curveNotes(r, axis, { tr, day, fmtPct, fmtEuro, hasBench }) {
  const out = [];
  const { breaks } = axis;
  if (breaks.length === 1) {
    const b = breaks[0];
    out.push(tr(
      `Nothing invested from ${day(b.from)} to ${day(b.to)} (${gapLength(b.days, tr)}): this period is cut out of the chart${hasBench ? ' and the index is paused' : ''}.`,
      `Rien d’investi du ${day(b.from)} au ${day(b.to)} (${gapLength(b.days, tr)}) : cette période est retirée de la courbe${hasBench ? ' et l’indice y est arrêté' : ''}.`,
    ));
  } else if (breaks.length) {
    const total = gapLength(breaks.reduce((s, b) => s + b.days, 0), tr);
    out.push(tr(
      `${breaks.length} periods with nothing invested (${total} in total) are cut out of the chart${hasBench ? ' and the index is paused' : ''}.`,
      `${breaks.length} périodes sans rien d’investi (${total} au total) sont retirées de la courbe${hasBench ? ' et l’indice y est arrêté' : ''}.`,
    ));
  }
  if (r.exited) {
    out.push(hasBench
      ? tr(`Fully sold on ${day(r.exited)}: the comparison stops that day.`, `Tout est vendu depuis le ${day(r.exited)} : la comparaison s’arrête ce jour-là.`)
      : tr(`Fully sold on ${day(r.exited)}.`, `Tout est vendu depuis le ${day(r.exited)}.`));
  }
  if (r.twr !== null && Math.abs(r.twr) >= 0.05 && Math.abs(r.gain) >= 1 && r.twr * r.gain < 0) {
    out.push(r.gain > 0
      ? tr(`The asset itself returned ${fmtPct(r.twr)} over the period, yet you are up ${fmtEuro(r.gain)}: the timing of your purchases and sales worked in your favor.`, `Le support fait ${fmtPct(r.twr)} sur la période, mais vous gagnez ${fmtEuro(r.gain)} : les dates de vos achats et ventes vous ont été favorables.`)
      : tr(`The asset itself returned ${fmtPct(r.twr)} over the period, yet you are down ${fmtEuro(r.gain)}: the timing of your purchases and sales worked against you.`, `Le support fait ${fmtPct(r.twr)} sur la période, mais vous perdez ${fmtEuro(Math.abs(r.gain))} : les dates de vos achats et ventes vous ont été défavorables.`));
  }
  return out;
}

/** Période retirée qui contient x (axe compressé), ou null. */
export const breakAt = (axis, x) => axis.breaks.find((b) => x > b.x0 && x < b.x1) || null;

/** Greffon Chart.js : une bande par période retirée (options.plugins.perfBreaks = { breaks, color, text, background, tr }). */
export const perfBreaks = {
  id: 'perfBreaks',
  beforeDatasetsDraw(chart, _args, o) {
    if (!o?.breaks?.length) return;
    const { top, bottom } = chart.chartArea;
    const g = chart.ctx;
    g.save();
    for (const b of o.breaks) {
      const x0 = chart.scales.x.getPixelForValue(b.x0);
      const x1 = chart.scales.x.getPixelForValue(b.x1);
      g.globalAlpha = 0.14;
      g.fillStyle = o.color;
      g.fillRect(x0, top, x1 - x0, bottom - top);
      g.globalAlpha = 0.7;
      g.strokeStyle = o.color;
      g.lineWidth = 1;
      g.setLineDash([3, 3]);
      for (const x of [x0, x1]) {
        g.beginPath();
        g.moveTo(x, top);
        g.lineTo(x, bottom);
        g.stroke();
      }
    }
    g.restore();
  },
  afterDatasetsDraw(chart, _args, o) {
    if (!o?.breaks?.length) return;
    const { bottom, left, right } = chart.chartArea;
    const g = chart.ctx;
    g.save();
    g.font = '10.5px Inter, system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    let free = -Infinity;
    for (const b of o.breaks) {
      const label = gapLength(b.days, o.tr);
      const w = g.measureText(label).width + 8;
      const mid = (chart.scales.x.getPixelForValue(b.x0) + chart.scales.x.getPixelForValue(b.x1)) / 2;
      const x = Math.max(left + w / 2, Math.min(right - w / 2, mid));
      if (x - w / 2 < free) continue; // pas de durées qui se chevauchent
      g.globalAlpha = 0.85;
      g.fillStyle = o.background;
      g.fillRect(x - w / 2, bottom - 17, w, 14);
      g.globalAlpha = 1;
      g.fillStyle = o.text;
      g.fillText(label, x, bottom - 4);
      free = x + w / 2;
    }
    g.restore();
  },
};
