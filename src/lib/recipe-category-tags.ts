/** Måltider der kan sættes med ét klik i publishing. Snack vises som «Snacks». */
export const QUICK_MEAL_CATEGORIES = ['Morgenmad', 'Frokost', 'Aftensmad', 'Snack', 'Desserter'] as const

const CATEGORY_ALIASES: Record<string, string[]> = {
  Snack: ['Snack', 'Snacks'],
  Desserter: ['Desserter', 'Dessert'],
}

export function categoryAliases(category: string): string[] {
  return CATEGORY_ALIASES[category] ?? [category]
}

export function quickMealLabel(category: string): string {
  if (category === 'Snack') return 'Snacks'
  return category
}

const MEAL_CATEGORY_BY_KEY: Record<string, string> = {
  morgenmad: 'Morgenmad',
  breakfast: 'Morgenmad',
  frokost: 'Frokost',
  lunch: 'Frokost',
  aftensmad: 'Aftensmad',
  middag: 'Aftensmad',
  dinner: 'Aftensmad',
  dessert: 'Desserter',
  snacks: 'Snack',
  snack: 'Snack',
}

/** Måltid vælges som hovedkategori foran emne-tags som Salater. */
const MEAL_MAIN_PRIORITY = [
  'Morgenmad',
  'Frokost',
  'Aftensmad',
  'Snack',
  'Snacks',
  'Desserter',
]

export function mealCategoryFromMaaltid(maaltid?: string | null): string | null {
  const key = (maaltid || '').trim().toLowerCase()
  if (!key) return null
  return MEAL_CATEGORY_BY_KEY[key] || null
}

/**
 * AI-gem brugte kun niche-navnet (fx «Sund mad») som kategori.
 * Måltidet fra genereringen lægges på som hovedkategori, og niche-navnet beholdes som underkategori.
 */
export function categoriesForGeneratedRecipe(
  nicheCategory: string,
  maaltid?: string | null
): { mainCategory: string; subCategories: string[] } {
  const meal = mealCategoryFromMaaltid(maaltid)
  const niche = nicheCategory.trim() || 'Aftensmad'
  if (!meal || meal === niche) {
    return { mainCategory: meal || niche, subCategories: [] }
  }
  return { mainCategory: meal, subCategories: [niche] }
}

export function recipeCategoryNames(recipe: {
  mainCategory?: string | null
  subCategories?: string[] | null
  dietaryCategories?: string[] | null
}): string[] {
  const all: string[] = []
  const push = (value?: string | null) => {
    const name = (value || '').trim()
    if (name && !all.includes(name)) all.push(name)
  }
  push(recipe.mainCategory)
  for (const category of recipe.subCategories || []) push(category)
  for (const category of recipe.dietaryCategories || []) push(category)
  return all
}

export function recipeHasCategory(recipe: {
  mainCategory?: string | null
  subCategories?: string[] | null
  dietaryCategories?: string[] | null
}, category: string): boolean {
  return listHasCategory(recipeCategoryNames(recipe), category)
}

export function listHasCategory(names: string[], category: string): boolean {
  const aliases = new Set(categoryAliases(category).map((name) => name.toLowerCase()))
  return names.some((name) => aliases.has(name.trim().toLowerCase()))
}

/** Slår kategorien til, eller fjerner den og kendte stavemåder (Snack/Snacks). */
export function nextCategoriesAfterToggle(current: string[], category: string): string[] {
  const aliases = new Set(categoryAliases(category).map((name) => name.toLowerCase()))
  const has = current.some((name) => aliases.has(name.trim().toLowerCase()))
  if (has) return current.filter((name) => !aliases.has(name.trim().toLowerCase()))
  return current.includes(category) ? current : [...current, category]
}

export function partitionRecipeCategories(
  all: string[],
  allowed: string[],
  dietary: string[],
  fallbackMain?: string | null
): { mainCategory: string; subCategories: string[]; dietaryCategories: string[] } {
  const unique: string[] = []
  for (const raw of all) {
    const name = raw.trim()
    if (name && !unique.includes(name)) unique.push(name)
  }

  const dietarySet = new Set(dietary)
  const allowedSet = new Set(allowed)
  const selectedDietary = unique.filter((category) => dietarySet.has(category))
  const allowedSelected = unique.filter(
    (category) => allowedSet.has(category) && !dietarySet.has(category)
  )
  const extras = unique.filter(
    (category) => !dietarySet.has(category) && !allowedSet.has(category)
  )
  const fallback = fallbackMain && unique.includes(fallbackMain.trim()) ? fallbackMain.trim() : ''
  const mainCategory =
    allowedSelected.find((category) => MEAL_MAIN_PRIORITY.includes(category)) ||
    allowedSelected[0] ||
    extras[0] ||
    fallback ||
    'Aftensmad'
  const subCategories = [...allowedSelected, ...extras].filter((category) => category !== mainCategory)

  return { mainCategory, subCategories, dietaryCategories: selectedDietary }
}

export function sameCategoryList(a?: string[] | null, b?: string[] | null): boolean {
  if (!a || !b || a.length !== b.length) return false
  return a.every((value, index) => value === b[index])
}
