// The three backgrounds, as CSS for the screen and drawn for the saved picture.

export const PAPERS = {
  blank: { name: 'Чистый', step: 32 },
  lines: { name: 'Линия', step: 40 },
  grid: { name: 'Клетка', step: 30 },
};

const SHEET = '#fffffd';
const RULE = '#c7d5e6';

export function paperCss(paper) {
  const { step } = PAPERS[paper];
  const across = `linear-gradient(to bottom, transparent ${step - 1}px, ${RULE} 0) 0 0 / 100% ${step}px`;
  const down = `linear-gradient(to right, transparent ${step - 1}px, ${RULE} 0) 0 0 / ${step}px 100%`;
  return { blank: SHEET, lines: `${across}, ${SHEET}`, grid: `${across}, ${down}, ${SHEET}` }[paper];
}

export function drawPaper(context, paper, width, height) {
  const { step } = PAPERS[paper];
  context.fillStyle = SHEET;
  context.fillRect(0, 0, width, height);
  context.fillStyle = RULE;
  if (paper !== 'blank') for (let y = step - 1; y < height; y += step) context.fillRect(0, y, width, 1);
  if (paper === 'grid') for (let x = step - 1; x < width; x += step) context.fillRect(x, 0, 1, height);
}
