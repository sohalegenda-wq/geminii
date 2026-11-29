function random() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}
const tempo = {
  прессинг: 1.13,
  оборона: 0.87,
  баланс: 1,
  контроль: 0.98,
  контратаки: 1.04,
};
const ball = {
  прессинг: 3,
  оборона: -3,
  баланс: 0,
  контроль: 8,
  контратаки: -6,
};
const pick = (items, r) => items[Math.floor(r() * items.length)];
function weighted(players, r) {
  const weights = players.map(
    (p) => ({ ВР: 0.15, ЗЩ: 1, ПЗ: 3, НП: 6 })[p.role] * (50 + p.rating),
  );
  let n = r() * weights.reduce((a, b) => a + b);
  return players[weights.findIndex((w) => (n -= w) < 0)];
}
export function play(f, r = random) {
  const teams = [f.home, f.away].map((t) => ({
    ...t,
    active: [...t.starters],
    roster: [...t.starters, ...t.bench],
    shots: 0,
    target: 0,
    xg: 0,
    goals: 0,
    ball: 0,
  }));
  const events = [];
  for (let minute = 1; minute <= 90; minute++) {
    for (const [i, t] of teams.entries())
      for (const sub of t.subs.filter((s) => s.minute === minute)) {
        const off = t.roster[sub.off],
          on = t.roster[sub.on];
        t.active[t.active.indexOf(off)] = on;
        events.push({
          minute,
          i,
          type: "замена",
          name: off.name,
          other: on.name,
        });
      }
    const power = teams.map(
      (t, i) =>
        t.active.reduce(
          (sum, p) =>
            sum +
            p.rating * (1 - p.fatigue / 320 - (minute * tempo[t.tactic]) / 800),
          0,
        ) /
          11 +
        t.cohesion / 8 +
        (i === 0 && !f.neutral ? 4 : 0),
    );
    const share = Math.max(
      0.18,
      Math.min(
        0.82,
        0.5 +
          (power[0] -
            power[1] +
            ball[teams[0].tactic] -
            ball[teams[1].tactic]) /
            180,
      ),
    );
    const i = r() < share ? 0 : 1,
      t = teams[i];
    t.ball++;
    if (r() < 0.03)
      events.push({
        minute,
        i,
        type: "жёлтая карточка",
        name: pick(t.active, r).name,
      });
    if (r() > 0.29 * tempo[t.tactic]) continue;
    const shooter = weighted(t.active, r);
    const chance = Math.max(
      0.03,
      Math.min(
        0.42,
        0.04 +
          r() * 0.17 +
          (shooter.rating - 50) / 550 +
          (power[i] - power[1 - i]) / 600,
      ),
    );
    t.shots++;
    t.xg += chance;
    if (r() < 0.43) {
      t.target++;
      if (r() < chance / 0.43) {
        t.goals++;
        events.push({
          minute,
          i,
          type: "гол",
          name: shooter.name,
          other:
            r() < 0.75
              ? weighted(
                  t.active.filter((p) => p !== shooter),
                  r,
                ).name
              : null,
        });
      }
    }
  }
  const stats = teams.map((t) => ({
    name: t.name,
    tactic: t.tactic,
    goals: t.goals,
    shots: t.shots,
    target: t.target,
    xg: +t.xg.toFixed(2),
    possession: Math.round((100 * t.ball) / 90),
  }));
  stats[1].possession = 100 - stats[0].possession;
  const marks = teams.flatMap((t, i) =>
    t.roster
      .filter(
        (p) =>
          t.starters.includes(p) ||
          t.active.includes(p) ||
          events.some(
            (e) => e.i === i && e.type === "замена" && e.other === p.name,
          ),
      )
      .map((p) => {
        const score = events
          .filter((e) => e.i === i)
          .reduce(
            (n, e) =>
              n +
              (e.type === "гол"
                ? e.name === p.name
                  ? 1.2
                  : e.other === p.name
                    ? 0.65
                    : 0
                : e.type === "жёлтая карточка" && e.name === p.name
                  ? -0.4
                  : 0),
            6 + p.rating / 120 + (t.goals - teams[1 - i].goals) * 0.12,
          );
        return {
          i,
          name: p.name,
          value: Math.max(1, Math.min(10, score)).toFixed(1),
        };
      }),
  );
  return { stats, events, marks };
}
export function protocol(id, m, p) {
  const [a, b] = m.stats;
  for (const [i, t] of m.stats.entries())
    if (
      m.events.filter((e) => e.type === "гол" && e.i === i).length !== t.goals
    )
      throw Error("score");
  const best = m.marks.reduce((prev, v) => (+v.value > +prev.value ? v : prev));
  const lines = [
    "SIM FTCL-3 | Протокол " + id,
    "Anti-Fraud · SAFE",
    a.name + " — " + b.name,
    "Итоговый счёт: " + a.goals + " : " + b.goals,
    "",
    "Ход матча",
  ];
  lines.push(
    ...m.events.map(
      (e) =>
        e.minute +
        "′ " +
        m.stats[e.i].name +
        " · " +
        e.type +
        " · " +
        e.name +
        (e.other
          ? e.type === "гол"
            ? " (ассист: " + e.other + ")"
            : " → " + e.other
          : ""),
    ),
  );
  if (!m.events.length) lines.push("Голов, карточек и замен не было.");
  lines.push("", "Статистика (хозяева / гости)");
  for (const [name, key] of [
    ["Владение, %", "possession"],
    ["Удары", "shots"],
    ["В створ", "target"],
    ["xG", "xg"],
  ])
    lines.push(name + ": " + a[key] + " / " + b[key]);
  lines.push("", "Оценки футболистов");
  for (const [i, t] of m.stats.entries())
    lines.push(
      t.name +
        " · " +
        m.marks
          .filter((x) => x.i === i)
          .map((x) => x.name + " " + x.value)
          .join(", "),
    );
  const key = {
    удары: "shots",
    владение: "possession",
    "качество моментов": "xg",
  }[p.focus];
  lines.push(
    "Лучший игрок: " +
      best.name +
      " (" +
      m.stats[best.i].name +
      ", " +
      best.value +
      ")",
    "",
    "Тактический анализ",
    a.name +
      " использовала тактику «" +
      a.tactic +
      "», " +
      b.name +
      " — «" +
      b.tactic +
      "».",
    "Акцент на " +
      {
        удары: "ударах",
        владение: "владении",
        "качество моментов": "качестве моментов",
      }[p.focus] +
      ": " +
      a[key] +
      " / " +
      b[key] +
      ".",
    a.goals === b.goals
      ? "Команды реализовали одинаковое число моментов."
      : (a.goals > b.goals ? a : b).name +
          " реализовала больше моментов и выиграла матч.",
  );
  if (p.style === "подробно")
    lines.push(
      "Реализация ударов в створ: " +
        a.goals +
        " из " +
        a.target +
        " у хозяев и " +
        b.goals +
        " из " +
        b.target +
        " у гостей.",
    );
  return lines.join("\n");
}
