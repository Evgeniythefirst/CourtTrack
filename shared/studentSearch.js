const russianVowel = /[аеиоуыэюя]/u
const perfectiveGerundSuffixes = [
  /(?:ившись|ывшись|ивши|ывши|ив|ыв)$/u,
  /[ая](?:вшись|вши|в)$/u,
]
const adjectiveSuffixes = [
  'ими', 'ыми', 'его', 'ого', 'ему', 'ому', 'ее', 'ие', 'ые', 'ое',
  'ей', 'ий', 'ый', 'ой', 'ем', 'им', 'ым', 'ом', 'их', 'ых', 'ую',
  'юю', 'ая', 'яя', 'ою', 'ею',
]
const participleSuffixes = ['ивш', 'ывш', 'ующ']
const participleAfterVowelSuffixes = ['ем', 'нн', 'вш', 'ющ', 'щ']
const verbSuffixes = [
  'ила', 'ыла', 'ена', 'ейте', 'уйте', 'ите', 'или', 'ыли', 'ей', 'уй',
  'ил', 'ыл', 'им', 'ым', 'ен', 'ило', 'ыло', 'ено', 'ят', 'ует', 'уют',
  'ит', 'ыт', 'ены', 'ить', 'ыть', 'ишь', 'ую', 'ю',
]
const verbAfterVowelSuffixes = [
  'ла', 'на', 'ете', 'йте', 'ли', 'й', 'л', 'ем', 'н', 'ло', 'но', 'ет',
  'ют', 'ны', 'ть', 'ешь',
]
const nounSuffixes = [
  'иями', 'ями', 'ами', 'иями', 'иям', 'иях', 'ием', 'ией', 'ия', 'ья',
  'ью', 'ию', 'ев', 'ов', 'ие', 'ье', 'еи', 'ии', 'ей', 'ой', 'ий',
  'ям', 'ем', 'ам', 'ом', 'ах', 'ях', 'а', 'я', 'ы', 'и', 'о', 'е',
  'у', 'ю', 'ь',
]
const wordPattern = /[\p{L}\d]+/gu

export function normalizeStudentText(value) {
  return value.normalize('NFKC').toLocaleLowerCase('ru').replace(/\s+/gu, ' ').trim()
}

function findRegionAfterVowelConsonant(value, start = 0) {
  for (let index = start; index < value.length - 1; index += 1) {
    if (russianVowel.test(value[index]) && !russianVowel.test(value[index + 1])) {
      return index + 2
    }
  }
  return value.length
}

function removeSuffix(value, regionStart, suffixes) {
  const region = value.slice(regionStart)
  const suffix = suffixes.find((candidate) => region.endsWith(candidate))
  return suffix ? value.slice(0, -suffix.length) : value
}

function removePattern(value, regionStart, patterns) {
  const region = value.slice(regionStart)
  for (const pattern of patterns) {
    const match = region.match(pattern)
    if (match) return value.slice(0, -match[0].length)
  }
  return value
}

export function stemRussianWord(value) {
  let word = normalizeStudentText(value).replace(/[^\p{L}\d]/gu, '')
  if (word.length < 4) return word

  const firstVowel = word.search(russianVowel)
  if (firstVowel < 0) return word
  const rvStart = firstVowel + 1
  const r1Start = findRegionAfterVowelConsonant(word)
  const r2Start = findRegionAfterVowelConsonant(word, r1Start)

  const perfective = removePattern(word, rvStart, perfectiveGerundSuffixes)
  if (perfective !== word) {
    word = perfective
  } else {
    word = removeSuffix(word, rvStart, ['ся', 'сь'])
    const adjective = removeSuffix(word, rvStart, adjectiveSuffixes)
    if (adjective !== word) {
      word = removeSuffix(adjective, rvStart, participleSuffixes)
      word = removePattern(word, rvStart, [
        /[ая](?:ем|нн|вш|ющ|щ)$/u,
      ])
    } else {
      const verb = removeSuffix(word, rvStart, verbSuffixes)
      if (verb !== word) {
        word = verb
      } else {
        const verbAfterVowel = removePattern(word, rvStart, [
          /[ая](?:ла|на|ете|йте|ли|й|л|ем|н|ло|но|ет|ют|ны|ть|ешь)$/u,
        ])
        word = verbAfterVowel !== word
          ? verbAfterVowel
          : removeSuffix(word, rvStart, nounSuffixes)
      }
    }
  }

  word = removeSuffix(word, rvStart, ['и'])
  word = removeSuffix(word, r2Start, ['ость', 'ост'])
  word = removeSuffix(word, rvStart, ['ейше', 'ейш'])
  if (word.endsWith('нн')) word = word.slice(0, -1)
  return word.endsWith('ь') ? word.slice(0, -1) : word
}

function tokenize(value) {
  return [...normalizeStudentText(value).matchAll(wordPattern)].map((match) => ({
    value: match[0],
    index: match.index,
    length: match[0].length,
  }))
}

export function getStudentTextMatchDetails(text, query) {
  const normalizedText = normalizeStudentText(text)
  const normalizedQuery = normalizeStudentText(query)
  if (!normalizedQuery) return null

  const phraseIndex = normalizedText.indexOf(normalizedQuery)
  if (phraseIndex >= 0) return { index: phraseIndex, length: normalizedQuery.length }

  const queryTokens = tokenize(normalizedQuery)
  const textTokens = tokenize(normalizedText)
  if (queryTokens.length === 0 || textTokens.length === 0) return null

  const matchedTokens = []
  for (const queryToken of queryTokens) {
    const stem = stemRussianWord(queryToken.value)
    const token = textTokens.find((candidate) => stemRussianWord(candidate.value) === stem)
    if (!token) return null
    matchedTokens.push(token)
  }

  const first = matchedTokens.reduce((left, right) => (
    right.index < left.index ? right : left
  ))
  return { index: first.index, length: first.length }
}

export function findStudentTextMatch(text, query) {
  return getStudentTextMatchDetails(text, query)?.index ?? -1
}

export function matchesStudentSearchTerms(text, query) {
  const textStems = new Set(tokenize(text).map(({ value }) => stemRussianWord(value)))
  const queryStems = tokenize(query).map(({ value }) => stemRussianWord(value))
  return queryStems.length > 0 && queryStems.every((stem) => textStems.has(stem))
}

export function matchesAnyStudentSearchTerm(text, query) {
  const textStems = new Set(tokenize(text).map(({ value }) => stemRussianWord(value)))
  return tokenize(query).some(({ value }) => textStems.has(stemRussianWord(value)))
}

export function searchStudentIndex(query, documents, indexData, limit = 100) {
  const normalizedQuery = query.trim()
  if (!normalizedQuery) return []

  const results = []
  for (const document of documents) {
    if (!document.localAvailable) continue
    const fragments = indexData[document.id]?.fragments ?? indexData[document.id]?.pages
    if (!Array.isArray(fragments)) continue
    for (const fragment of fragments) {
      if (typeof fragment?.text !== 'string') continue
      const match = getStudentTextMatchDetails(fragment.text, normalizedQuery)
      if (!match) continue
      results.push({
        document,
        page: fragment.page,
        text: fragment.text,
        sectionId: fragment.sectionId ?? null,
        sectionTitle: fragment.sectionTitle ?? null,
        sectionPath: Array.isArray(fragment.sectionPath) ? fragment.sectionPath : [],
        paragraphId: fragment.paragraphId ?? null,
        paragraphTitle: fragment.paragraphTitle ?? null,
        fragmentId: fragment.id ?? null,
        matchIndex: match.index,
        matchLength: match.length,
      })
      if (results.length >= limit) return results
    }
  }
  return results
}
