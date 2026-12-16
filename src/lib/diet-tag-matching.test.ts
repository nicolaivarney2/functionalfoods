import assert from 'node:assert/strict'
import test from 'node:test'
import { recipeTagsMatchDietQuery } from './diet-tag-matching'
import { recipeMatchesFamilieCategories, recipeMatchesOverviewCategory } from './recipe-diet-matcher'
import { getDietaryCategories } from './recipe-tag-mapper'

test('Kalorietælling-mærket matcher familiemad-id og kalorietælling-forespørgsler', () => {
  for (const query of ['familiemad', 'kalorietælling', 'kalorietaelling', 'Kalorietælling']) {
    assert.equal(recipeTagsMatchDietQuery(['Kalorietælling'], query), true, query)
    assert.equal(recipeTagsMatchDietQuery(['Familiemad'], query), true, query)
  }
  assert.equal(recipeTagsMatchDietQuery(['Keto'], 'kalorietælling'), false)
})

test('Kalorietælling-listen tager både nyt og gammelt mærke', () => {
  assert.equal(recipeMatchesFamilieCategories({ dietaryCategories: ['Kalorietælling'] }), true)
  assert.equal(recipeMatchesFamilieCategories({ dietaryCategories: ['Familiemad', 'Keto'] }), true)
  assert.equal(recipeMatchesOverviewCategory({ dietaryCategories: ['Kalorietælling'] }, 'Familiemad'), true)
  assert.equal(recipeMatchesFamilieCategories({ dietaryCategories: ['Keto'] }), false)
})

test('generatoren gemmer kalorietælling-opskrifter som Kalorietælling', () => {
  assert.deepEqual(getDietaryCategories('familiemad'), ['Kalorietælling'])
})
