// Small heraldic marks, drawn on a common 48-unit grid.
const symbols = {
  "crossed-axes":
    '<path d="m9 42 27-33m3 33L12 9M4 15 14 5l13 9-5 6-7-4-3 7Q6 21 4 15ZM44 15 34 5l-13 9 5 6 7-4 3 7q6-2 8-8ZM7 39l5 4m29-4-5 4"/>',
  daggers:
    '<path d="M9 36 32 13m-3-2 8-4 5-1-2 7-5 5-12 11-4-5zM7 19l13 14M6 15l8 3 6-6-4-6zM9 8l14 14M27 31l10 11 4-5-10-10M34 24l-11 12"/>',
  shield: '<path d="M7 12 24 5l17 7v12q-2 11-17 19Q9 35 7 24ZM24 6v36M9 27l15-10 15 10M12 32l12-8 12 8"/>',
  bow: '<path d="M7 10q23-4 31 31M8 9l30 32M8 40 41 7M30 8l11-1-2 10M6 33l9-7v8l-9 8zM14 5 5 13m29 30 8-8"/>',
  spark:
    '<path d="m24 3 5 15 14 6-14 5-5 15-5-15-15-5 15-6zM24 13v20M13 24h22M7 7l6 6m22 22 6 6M39 4v10m-5-5h10M8 33v9m-4-4h9"/>',
  sword:
    '<path d="M24 4 19 12v19h10V12ZM24 12v17m-13 0h26m-13 2v9m-4 1h8M7 24a17 17 0 0 1 9-16m16 0a17 17 0 0 1 9 16M9 10l-4-4m34 4 4-4M5 18H2m44 0h-3"/>',
  moon: '<path d="M24 4a20 20 0 1 0 20 25q-13 8-23-3T24 4ZM32 9l3 7 7 3-7 2-3 7-2-7-7-2 7-3z"/>',
  sun: '<circle cx="24" cy="24" r="12"/><path d="M24 2v7m0 30v7M2 24h7m30 0h7M8 8l5 5m22 22 5 5M8 40l5-5m22-22 5-5M24 15l3 6 6 3-6 3-3 6-3-6-6-3 6-3z"/>',
  lyre: '<path d="M14 5q-13 8 1 24l9 8 9-8Q47 13 34 5l-4 6q-6 5-12 0zM17 10v18m7-14v21m7-25v18M10 19h28M24 37v4m-9 1h18"/>',
  lightning: '<path d="M26 3 10 27h13l-4 18 20-27H26l6-15zM10 15Q4 15 4 23m33 12q7-3 7-12"/>',
  wind: '<path d="M4 17h23a7 7 0 1 0-7-7M7 24h30a6 6 0 1 0-5-9M13 31h13a6 6 0 1 1-6 6M4 31h3"/>',
  logo: '<path d="M24 2 44 13v22L24 46 4 35V13ZM24 2 11 30h26ZM4 13l20 4 20-4M24 46V30M4 35l7-5m26 0 7 5M11 30l13-13 13 13"/>',
  open: '<path d="M5 37V10h15l5 6h16v7M6 38l6-15h32l-6 15Z"/>',
  save: '<path d="M24 5v26m-10-9 10 10 10-10M6 31v9h36v-9"/>',
  next: '<path d="M6 24h35M27 10l14 14-14 14"/>',
  check: '<path d="m7 24 11 11L41 11"/>',
  heart: '<path d="M24 41 7 24C-5 8 16 0 24 14 32 0 53 8 41 24Z"/>',
  plus: '<path d="M24 7v34M7 24h34"/>',
};
export function icon(name, size = 24) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="${size < 25 ? 3.5 : 2.4}" stroke-linejoin="round" stroke-linecap="round">${Object.hasOwn(symbols, name) ? symbols[name] : symbols.logo}</svg>`;
}

// Layered ink landscape with a seeded skyline, so changing steps never moves the trees.
export function scene(name) {
  let seed = 13;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function forest(y, color, height, count) {
    let trees = "";
    for (let i = 0; i < count; i++) {
      const x = rand() * 560 - 10,
        edge = Math.abs(x - 270) / 270;
      const h = (0.18 + 0.82 * edge) * height * (0.26 + 0.74 * rand());
      trees += `<use href="#pine" transform="translate(${x} ${y + 20 - edge * 35}) scale(${h / 100})"/>`;
    }
    return `<g fill="${color}">${trees}</g>`;
  }
  const axe = `<g id="axe" stroke="#302e29" stroke-linejoin="round" stroke-width="3">
    <path fill="#9c5733" d="M-5-94H5L7 99H-7Z"/><path stroke="#ecc284" d="M-2-77v172"/>
    <path fill="#875337" d="M-6 31H6l2 60H-8Z"/>
    <path stroke-width="2" d="M-6 32l12 9-12 8 12 8-12 8 12 8-12 8 12 8"/>
    <path fill="#d9aa61" d="M-9 92H9v9H-9zM-8 27H8v6H-8zM-8-98H8v8H-8z"/>
    <path fill="#33565a" d="M-38-104Q-20-81 0-87Q20-81 38-104Q60-76 38-41Q22-62 0-60Q-22-62-38-41Q-60-76-38-104Z"/>
    <path fill="#ebdfba" d="M38-104Q60-76 38-41L31-48Q49-74 32-97ZM-38-104Q-60-76-38-41L-31-48Q-49-74-32-97Z"/>
    <path fill="none" stroke="#d9ad69" stroke-width="2" d="M-29-88-15-74-29-60-24-74ZM29-88 15-74 29-60 24-74Z"/>
    <path fill="#d4a05c" d="M0-96 12-74 0-52-12-74Z"/><path fill="#315354" d="M0-81 4-74 0-67-4-74Z"/>
  </g>`;
  return `<svg viewBox="0 0 540 260" preserveAspectRatio="xMidYMid slice" class="scene" aria-hidden="true">
    <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#92b8ae"/><stop offset=".54" stop-color="#f6d396"/><stop offset="1" stop-color="#cd8053"/></linearGradient>
    <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".56" numOctaves="3" stitchTiles="stitch"/></filter>
    <path id="pine" d="M0-100l-9 30 5-2-12 22 8-3-14 24 10-5-16 25 24-8v26h8v-26l24 8-16-25 10 5-14-24 8 3-12-22 5 2Z"/>
    ${axe}</defs>
    <path fill="url(#sky)" d="M0 0h540v260H0z"/>
    <circle fill="#ffedb8" cx="270" cy="135" r="111"/>
    <circle fill="none" stroke="#fff2be" cx="270" cy="135" r="119"/>
    <path fill="#ffecd0" opacity=".68" d="M-20 62 86 48l-20 8 114 4-64 6 22 5H-5ZM399 77l91-22 9 9 49-12v19l-75 11zM13 97l111-17-16 9 113 6z"/>
    <path fill="#75928a" d="M0 98 52 46l27 43 17-23 80 79 24-26 91 58 135-89 23 13 32-60 22 31 17-8 20 22v190H0"/>
    <path fill="#f6e7c9" d="M0 98 52 46l27 43-30-24-10 22 4-20ZM65 120l31-54 80 79-73-58-6 19-5-21ZM449 101l32-60 22 31-23-14 3 12-9-4Z"/>
    <path fill="#496e68" d="M0 117 40 96l82 65 38-7 111 55 56-38 23 4 57-57 15 9 54-47 68 37v162H0Z"/>
    ${forest(213, "#385b55", 115, 125)}
    <path fill="#284a46" d="M0 151 87 174l76 36 135 27 143-64 99-28v130H0Z"/>
    ${forest(250, "#183c36", 195, 108)}
    <path fill="#173933" d="M0 196Q66 190 193 243T540 188V260H0Z"/>
    <path stroke="#244b45" stroke-width="2" fill="none" d="M100 43q10-1 14 5 4-9 14-9m-5-11q6 0 10 4 2-6 9-6m252 19q6 0 10 4 2-6 9-6"/>
    ${
      name === "crossed-axes"
        ? '<g transform="translate(270 130) scale(1.04)"><use href="#axe" transform="rotate(42)"/><use href="#axe" transform="rotate(-42)"/></g>'
        : `<g style="color:#214641" transform="translate(196 58)">${icon(name, 148)}</g>`
    }
    <path filter="url(#grain)" opacity=".17" d="M0 0h540v260H0z"/>
    </svg>`;
}
