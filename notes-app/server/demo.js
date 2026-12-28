// Sample notes for `npm run demo`: a full map to look around without writing anything first.

const NOTES = [
  ['lines', 'Второй закон Ньютона\nСила равна массе, умноженной на ускорение: F = ma.\nПри той же силе тяжёлое тело получает меньшее ускорение.'],
  ['lines', 'Третий закон Ньютона\nСила действия равна силе противодействия и направлена навстречу.\nРакета летит за счёт этого.'],
  ['grid', 'Kinetic energy\nE = mv²/2. Doubling the velocity makes the energy four times bigger.\nEnergy is conserved, only its form changes.'],
  ['grid', 'Импульс\np = mv. В замкнутой системе импульс сохраняется.\nСила это скорость изменения импульса.'],
  ['grid', 'Производная\nПредел отношения приращения функции к приращению аргумента.\nПроизводная координаты по времени это скорость.'],
  ['grid', 'Первообразная и интеграл\nИнтеграл функции на отрезке это площадь под графиком.\nФормула Ньютона и Лейбница связывает интеграл с производной.'],
  ['blank', 'Pythagorean theorem\nIn a right triangle a² + b² = c².\nProof: two squares with the side a + b.'],
  ['lines', 'Фотосинтез\nХлорофилл в клетке ловит свет, растение делает глюкозу из воды и CO₂.\nФермент ускоряет реакцию.'],
  ['lines', 'Cell and energy\nMitochondria turn glucose into ATP, the fuel of the cell.\nEach cell has hundreds of them.'],
  ['lines', 'ДНК\nДве цепи, четыре буквы. Ген это участок ДНК с рецептом белка.\nБелок собирается в клетке на рибосоме.'],
  ['blank', 'Причины Первой мировой войны\nСоюзы, гонка вооружений, борьба империй за рынки.\nПовод: убийство в Сараево в 1914 году.'],
  ['blank', 'Версальский договор\nПодписан в 1919 году после войны. Германия теряет земли и платит репарации.\nУсловия договора готовят следующую войну.'],
  ['lines', 'Bubble sort\nCompare neighbours in the array and swap them. Repeat the loop until nothing moves.\nThe algorithm needs about n² steps.'],
  ['lines', 'Обход графа в ширину\nАлгоритм идёт слоями: сначала соседи, потом соседи соседей.\nОчередь хранит, какая вершина следующая.'],
  ['blank', 'Мысль на потом\nПочему осенью небо кажется выше?'],
];

export const isSample = (page) => NOTES.some(([, typed]) => typed === page.typed);

export async function fill(library) {
  if (library.snapshot().pages.length) return;
  for (const [paper, typed] of NOTES) await library.addPage({ from: 'sheet', paper, typed });
}
