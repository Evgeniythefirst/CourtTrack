export const studentCategories = [
  { id: 'overview', label: 'Обзоры судебной практики' },
  { id: 'plenum', label: 'Постановления Пленума' },
  { id: 'saved', label: 'Мои материалы' },
]

export const studentDocuments = [
  {
    id: 'vsrf-review-1-2026',
    title: 'Обзор судебной практики Верховного Суда РФ № 1 (2026)',
    type: 'Обзор судебной практики',
    date: '25.03.2026',
    category: 'overview',
    description: 'Утверждён постановлением Президиума Верховного Суда РФ от 25.03.2026 № 5А/2026.',
    officialUrl: 'https://vsrf.ru/documents/all/35663',
    fileName: 'reviews/vsrf-review-1-2026.pdf',
  },
  {
    id: 'vsrf-review-2-2026',
    title: 'Обзор судебной практики Верховного Суда РФ № 2 (2026)',
    type: 'Обзор судебной практики',
    date: '01.07.2026',
    category: 'overview',
    description: 'Утверждён постановлением Президиума Верховного Суда РФ от 01.07.2026 № 18А/2026. В исходном PDF постановление занимает страницу 1, обзор начинается со страницы 2.',
    officialUrl: 'https://vsrf.ru/documents/all/36136',
    fileName: 'reviews/vsrf-review-2-2026.pdf',
  },
  {
    id: 'vsrf-review-3-2026',
    title: 'Обзор судебной практики Верховного Суда РФ № 3 (2026)',
    type: 'Обзор судебной практики',
    date: '14.10.2026',
    category: 'overview',
    description: 'Утверждён постановлением Президиума Верховного Суда РФ от 14.10.2026 № 21А/2026.',
    officialUrl: 'https://vsrf.ru/documents/all/37961',
    fileName: 'reviews/vsrf-review-3-2026.pdf',
  },
  {
    id: 'vsrf-plenum-27-2018',
    title: 'Постановление Пленума Верховного Суда РФ от 26.06.2018 № 27 «Об оспаривании крупных сделок и сделок, в совершении которых имеется заинтересованность»',
    type: 'Постановление Пленума',
    date: '26.06.2018',
    category: 'plenum',
    description: 'О разъяснениях по оспариванию крупных сделок и сделок с заинтересованностью.',
    officialUrl: 'https://vsrf.ru/documents/all/26968',
    fileName: 'plenums/vsrf-plenum-27-2018.pdf',
  },
  {
    id: 'vsrf-plenum-25-2015',
    title: 'Постановление Пленума Верховного Суда РФ от 23.06.2015 № 25 «О применении судами некоторых положений раздела I части первой Гражданского кодекса Российской Федерации»',
    type: 'Постановление Пленума',
    date: '23.06.2015',
    category: 'plenum',
    description: 'О разъяснениях по применению положений раздела I части первой ГК РФ.',
    officialUrl: 'https://vsrf.ru/documents/all/8435',
    fileName: 'plenums/vsrf-plenum-25-2015.pdf',
  },
]

const studentDocumentIds = new Set(studentDocuments.map(({ id }) => id))

export function validateSavedStudentDocumentIds(value) {
  if (!Array.isArray(value) || value.length > studentDocuments.length) {
    throw new TypeError('Expected an array of saved student document IDs.')
  }

  const ids = new Set()
  for (const id of value) {
    if (typeof id !== 'string' || !studentDocumentIds.has(id) || ids.has(id)) {
      throw new TypeError('Saved student document IDs are invalid.')
    }
    ids.add(id)
  }

  return [...ids]
}
