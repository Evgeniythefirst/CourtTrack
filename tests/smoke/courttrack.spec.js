import { expect, test } from '@playwright/test'

test('public CourtTrack search opens an arbitration case card', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' })

  await expect(page.getByRole('heading', { name: 'Судебная практика — под контролем.' })).toBeVisible()
  const search = page.getByRole('searchbox', { name: 'Поиск по номеру дела или ИНН участника' })
  await expect(search).toBeVisible()

  await search.fill('А40-1000/2024')

  const resultsRegion = page.getByRole('region', { name: 'Результаты поиска' })
  await expect(resultsRegion).toBeVisible()
  const resultCard = page.getByRole('article', { name: 'Открыть дело А40-1000/2024' })
  await expect(resultCard).toBeVisible()
  await expect(resultCard.getByRole('button', { name: 'А40-1000/2024' })).toBeVisible()

  await resultCard.click()

  await expect(page.getByRole('heading', { name: 'А40-1000/2024', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Стороны и суд' })).toBeVisible()
  await expect(page.getByText('Сведения показаны по данным DataNewton и КАД.')).toBeVisible()
})
