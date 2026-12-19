'use client'

import { useState, useEffect, ChangeEvent, useMemo, useRef } from 'react'
import type { IngredientGroup, Recipe } from '@/types/recipe'
import AutoPublisher from '@/components/AutoPublisher'
import RecipeNutritionRecalculator from '@/components/RecipeNutritionRecalculator'
import IngredientMatchesBox from '@/components/IngredientMatchesBox'
import FridaIngredientMatchStatus from '@/components/FridaIngredientMatchStatus'
import SlotScheduler from '@/components/SlotScheduler'
import { useAdminAuth } from '@/hooks/useAdminAuth'
import {
  SENSE_SPISEKASSE_GROUP_TITLES,
  buildSenseIngredientGroupsFromAssignments,
  inferSenseGroupLabelsInListOrder,
  recipeHasSenseSpisekasse,
  senseGroupAssignmentsFromRecipeGroups,
} from '@/lib/sense-spisekasse'
import { formatIngredientQuantityLabel } from '@/lib/recipe-ingredient-amount'
import {
  collectRecipeIngredients,
  expandIngredientTagsInInstruction,
  ingredientNameTagForLine,
  instructionsForAdminEdit,
  linkIngredientTagsInText,
} from '@/lib/recipe-ingredient-tags'
import { Pencil, Plus, X } from 'lucide-react'
import AdminImagePreview from '@/components/admin/AdminImagePreview'
import {
  comparePublishingRecipes,
  formatAdminListDate,
  publishedSortKey,
  recipeTimestamp,
  type PublishingListSort,
} from '@/lib/admin-publishing-sort'
import {
  QUICK_MEAL_CATEGORIES,
  categoryAliases,
  listHasCategory,
  nextCategoriesAfterToggle,
  partitionRecipeCategories,
  quickMealLabel,
  recipeCategoryNames,
  recipeHasCategory,
  sameCategoryList,
} from '@/lib/recipe-category-tags'

interface RecipeWithTips extends Recipe {
  personalTips?: string
  scheduledDate?: Date
  scheduledTime?: string
}

interface Schedule {
  recipeId: string
  scheduledDate: Date
  status: 'scheduled' | 'published'
  scheduledTime?: string
}

type QualityFilter =
  | 'all'
  | 'missing-image'
  | 'missing-description'
  | 'missing-categories'
  | 'ai-missing-lunch'

function CategoryChip({
  label,
  active,
  tone,
  onClick,
}: {
  label: string
  active: boolean
  tone: 'meal' | 'topic' | 'diet'
  onClick: () => void
}) {
  const activeClass =
    tone === 'meal'
      ? 'bg-green-600 text-white border-green-600'
      : tone === 'diet'
        ? 'bg-purple-600 text-white border-purple-600'
        : 'bg-blue-600 text-white border-blue-600'
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${
        active ? activeClass : 'bg-white text-gray-700 border-gray-300 hover:border-gray-500'
      }`}
    >
      {label}
    </button>
  )
}

function formatPublishingIngredientLine(ing: {
  amount?: number
  unit?: string
  name?: string
  notes?: string | null
}): string {
  const label = formatIngredientQuantityLabel(
    {
      amount: Number(ing.amount) || 0,
      unit: String(ing.unit || ''),
      name: String(ing.name || '').trim(),
    },
    1
  )
  const notes = String(ing.notes || '').trim()
  return notes ? `${label} — ${notes}` : label
}

export default function AdminPublishingPage() {
  const { isAdmin, checking } = useAdminAuth()
  const [recipes, setRecipes] = useState<RecipeWithTips[]>([])
  const [selectedRecipe, setSelectedRecipe] = useState<RecipeWithTips | null>(null)
  const [personalTips, setPersonalTips] = useState('')
  const [editingTips, setEditingTips] = useState(false)
  const [editingDescription, setEditingDescription] = useState(false)
  const [description, setDescription] = useState('')
  const [categories, setCategories] = useState<string[]>([])
  const [categorySaveError, setCategorySaveError] = useState('')
  const [savingCategoryIds, setSavingCategoryIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [selectedTime, setSelectedTime] = useState('09:00')
  /** Default «alle» så nye AI-gem (planlagte) ikke forsvinder bag filteret «Udgivne». */
  const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'scheduled' | 'published'>('all')
  const [searchFilter, setSearchFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [tipsFilter, setTipsFilter] = useState<'all' | 'with' | 'without'>('all')
  const [qualityFilter, setQualityFilter] = useState<QualityFilter>('all')
  /** Senest udgivet er default. Sidst ændret følger updatedAt, som før også rykkede sig ved sidevisning. */
  const [listSort, setListSort] = useState<PublishingListSort>('publishedAt')
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null)
  const [selectedDate, setSelectedDate] = useState('')
  const [saving, setSaving] = useState(false)
  const [nutritionBatchSize, setNutritionBatchSize] = useState<25 | 50>(25)
  const [nutritionBatchOffset, setNutritionBatchOffset] = useState(0)
  const [nutritionBatchRunning, setNutritionBatchRunning] = useState(false)
  const [nutritionBatchResult, setNutritionBatchResult] = useState<{
    totalRecipes: number
    offset: number
    limit: number
    nextOffset: number
    hasMore: boolean
    processed: number
    success: number
    errors: number
    details?: Array<{
      recipeId: string
      title: string
      status: 'success' | 'error'
      message: string
      matchedIngredients?: number
      totalIngredients?: number
      calories?: number
    }>
  } | null>(null)
  const [isScheduling, setIsScheduling] = useState(false)
  const [scheduleSuccess, setScheduleSuccess] = useState(false)
  const [allowedCategories, setAllowedCategories] = useState<string[]>([])
  const [dietaryCategories, setDietaryCategories] = useState<string[]>([])
  const [editingIngredients, setEditingIngredients] = useState(false)
  const [editingInstructions, setEditingInstructions] = useState(false)
  const [editedIngredients, setEditedIngredients] = useState<any[]>([])
  const [editedInstructions, setEditedInstructions] = useState<any[]>([])
  const [editingServings, setEditingServings] = useState(false)
  const [servingsInput, setServingsInput] = useState<number>(1)
  const [rebuildingSenseGroups, setRebuildingSenseGroups] = useState(false)
  /** Sense: parallel med `editedIngredients` — spisekasse-rubrik pr. linje. */
  const [ingredientSenseGroups, setIngredientSenseGroups] = useState<string[]>([])
  const instructionCaretRef = useRef({ index: 0, start: 0, end: 0 })
  const categoryListsRef = useRef<Map<string, string[]>>(new Map())
  const categorySaveChain = useRef<Promise<void>>(Promise.resolve())
  const categorySavePending = useRef<Map<string, number>>(new Map())
  const selectedRecipeIdRef = useRef<string | null>(null)
  const instructionTextareaRefs = useRef<Array<HTMLTextAreaElement | null>>([])

  const rememberInstructionCaret = (index: number, el: HTMLTextAreaElement) => {
    instructionCaretRef.current = {
      index,
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.selectionStart ?? el.value.length,
    }
  }

  const insertIngredientTagAtCaret = (tag: string) => {
    const caret = instructionCaretRef.current
    setEditedInstructions((prev) => {
      if (!prev.length) return prev
      const safeIndex = Math.min(Math.max(caret.index, 0), prev.length - 1)
      const current = String(prev[safeIndex].instruction || '')
      const start = Math.min(Math.max(caret.start, 0), current.length)
      const end = Math.min(Math.max(caret.end, start), current.length)
      const next = `${current.slice(0, start)}${tag}${current.slice(end)}`
      const updated = [...prev]
      updated[safeIndex] = { ...prev[safeIndex], instruction: next }
      const newPos = start + tag.length
      instructionCaretRef.current = { index: safeIndex, start: newPos, end: newPos }
      queueMicrotask(() => {
        const el = instructionTextareaRefs.current[safeIndex]
        if (!el) return
        el.focus()
        el.setSelectionRange(newPos, newPos)
      })
      return updated
    })
  }

  useEffect(() => {
    loadRecipes()
    loadAllowedCategories()
    loadDietaryCategories()
  }, [])

  const loadAllowedCategories = async () => {
    try {
      const response = await fetch('/api/admin/recipe-categories')
      if (response.ok) {
        const data = await response.json()
        setAllowedCategories(data.categories || [])
      }
    } catch (error) {
      console.error('Error loading allowed categories:', error)
      // Fallback to default categories
      setAllowedCategories([
        'Aftensmad', 'Verden rundt', 'Frokost', 'Is og sommer', 'Salater',
        'Fisk', 'Morgenmad', 'God til to dage', 'Vegetar', 'Tilbehør',
        'Bagværk', 'Madpakke opskrifter', 'Desserter', 'Fatbombs',
        'Food prep', 'Simre retter', 'Dip og dressinger'
      ])
    }
  }

  const loadDietaryCategories = async () => {
    try {
      const response = await fetch('/api/admin/dietary-categories')
      if (response.ok) {
        const data = await response.json()
        setDietaryCategories(data.categories || [])
      }
    } catch (error) {
      console.error('Error loading dietary categories:', error)
      // Fallback to default dietary categories
      setDietaryCategories([
        'Keto', 'Sense', 'GLP-1 kost', 'Proteinrig kost', 'Anti-inflammatorisk',
        'Fleksitarisk', '5:2 diæt', 'Kalorietælling', 'Low carb',
      ])
    }
  }

  const loadRecipes = async (
    sort: PublishingListSort = listSort,
    options?: { silent?: boolean }
  ) => {
    try {
      if (!options?.silent) setLoading(true)
      // Tilføj cache-busting for at sikre frisk data
      const response = await fetch(`/api/admin/recipes?sort=${sort}&t=${Date.now()}`, {
        cache: 'no-store'
      })
      if (!response.ok) {
        throw new Error('Kunne ikke hente opskrifter')
      }
      
      const data = await response.json()
      // API returns { recipes: [...] } format
      const recipesArray = data.recipes || []
      const recipesWithTips = recipesArray.map((recipe: any) => ({
        ...recipe,
        personalTips: recipe.personalTips || '',
        scheduledDate: recipe.scheduledDate ? new Date(recipe.scheduledDate) : undefined,
        scheduledTime: recipe.scheduledTime || '09:00'
      }))
      
      setRecipes(recipesWithTips)
      categoryListsRef.current = new Map(
        recipesWithTips.map((recipe: RecipeWithTips) => [recipe.id, recipeCategoryNames(recipe)])
      )
      
      // Initialiser schedules baseret på database status
      const initialSchedules: Schedule[] = recipesWithTips
        .filter((recipe: RecipeWithTips) => recipe.status === 'scheduled' && recipe.scheduledDate)
        .map((recipe: RecipeWithTips) => ({
          recipeId: recipe.id,
          scheduledDate: recipe.scheduledDate!,
          status: 'scheduled' as const,
          scheduledTime: recipe.scheduledTime
        }))
      
      setSchedules(initialSchedules)
      
    } catch (error) {
      console.error('Error loading recipes:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleRecipeSelect = async (recipe: RecipeWithTips) => {
    setSelectedRecipe(recipe)
    selectedRecipeIdRef.current = recipe.id
    setEditingTips(false)
    setEditingDescription(false)
    setEditingIngredients(false)
    setEditingInstructions(false)
    setEditingServings(false)
    
    // Sæt de oprindelige værdier fra opskriften
    setDescription(recipe.description || '')
    setCategories(categoryListsRef.current.get(recipe.id) ?? recipeCategoryNames(recipe))
    setCategorySaveError('')
    
    // Sæt ingredienser og instruktioner til redigering
    setEditedIngredients(recipe.ingredients || [])
    setEditedInstructions(recipe.instructions || [])
    setServingsInput(Math.max(1, Math.round(Number(recipe.servings) || 1)))
    
    // Sæt selectedDate og selectedTime baseret på eksisterende planlægning
    const existingSchedule = schedules.find(s => s.recipeId === recipe.id)
    if (existingSchedule?.scheduledDate) {
      setSelectedDate(existingSchedule.scheduledDate.toISOString().split('T')[0])
      setSelectedTime(existingSchedule.scheduledTime || '09:00')
    } else {
      setSelectedDate('')
      setSelectedTime('09:00')
    }
    
    try {
      // Hent personalTips fra database
      const response = await fetch(`/api/recipes/${recipe.slug}/personal-tips`)
      if (response.ok) {
        const data = await response.json()
        setPersonalTips(data.personalTips || '')
      } else {
        setPersonalTips(recipe.personalTips || '')
      }
    } catch (error) {
      console.error('Error fetching personal tips:', error)
      setPersonalTips(recipe.personalTips || '')
    }
  }

  const savePersonalTips = async () => {
    if (!selectedRecipe) return

    try {
      // Gem til database via API
      const response = await fetch(`/api/recipes/${selectedRecipe.slug}/personal-tips`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ personalTips }),
      })

      if (!response.ok) {
        throw new Error('Kunne ikke gemme tips')
      }

      // Opdater local state
      const updatedRecipes = recipes.map(recipe => 
        recipe.id === selectedRecipe.id 
          ? { ...recipe, personalTips: personalTips }
          : recipe
      )
      setRecipes(updatedRecipes)
      
      const updatedRecipe = { ...selectedRecipe, personalTips: personalTips }
      setSelectedRecipe(updatedRecipe)
      setEditingTips(false)
      
      console.log('✅ Personal tips gemt for:', selectedRecipe.title)
      
    } catch (error) {
      console.error('❌ Error saving tips:', error)
      alert('Kunne ikke gemme tips. Prøv igen.')
    }
  }

  const saveDescription = async () => {
    if (!selectedRecipe) return

    try {
      // Gem til database via API
      const response = await fetch(`/api/admin/recipes`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          recipeId: selectedRecipe.id,
          description: description 
        }),
      })

      if (!response.ok) {
        throw new Error('Kunne ikke gemme beskrivelse')
      }

      // Opdater local state
      const updatedRecipes = recipes.map(recipe => 
        recipe.id === selectedRecipe.id 
          ? { ...recipe, description: description }
          : recipe
      )
      setRecipes(updatedRecipes)
      
      const updatedRecipe = { ...selectedRecipe, description: description }
      setSelectedRecipe(updatedRecipe)
      setEditingDescription(false)
      
      console.log('✅ Beskrivelse gemt for:', selectedRecipe.title)
      
    } catch (error) {
      console.error('❌ Error saving description:', error)
      alert('Kunne ikke gemme beskrivelse. Prøv igen.')
    }
  }

  const applyCategorySplit = (
    recipeId: string,
    split: { mainCategory: string; subCategories: string[]; dietaryCategories: string[] }
  ) => {
    const names = recipeCategoryNames(split)
    setRecipes((prev) => prev.map((recipe) => (recipe.id === recipeId ? { ...recipe, ...split } : recipe)))
    setSelectedRecipe((prev) => (prev && prev.id === recipeId ? { ...prev, ...split } : prev))
    if (selectedRecipeIdRef.current === recipeId) setCategories(names)
  }

  const markCategorySaving = (recipeId: string, delta: number) => {
    const next = (categorySavePending.current.get(recipeId) || 0) + delta
    if (next <= 0) categorySavePending.current.delete(recipeId)
    else categorySavePending.current.set(recipeId, next)
    setSavingCategoryIds(new Set(categorySavePending.current.keys()))
  }

  const enqueueCategorySave = (
    recipeId: string,
    split: { mainCategory: string; subCategories: string[]; dietaryCategories: string[] },
    snapshot: string[],
    previous: string[]
  ) => {
    const job = categorySaveChain.current
      .catch(() => undefined)
      .then(async () => {
        markCategorySaving(recipeId, 1)
        try {
          const response = await fetch('/api/admin/recipes', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              recipeId,
              mainCategory: split.mainCategory,
              subCategories: split.subCategories,
              dietaryCategories: split.dietaryCategories,
            }),
          })
          if (!response.ok) {
            const errorData = await response.json().catch(() => ({}))
            throw new Error(errorData.error || 'Kunne ikke gemme kategorier')
          }
          const result = await response.json()
          const server = result.data || {}
          if (!sameCategoryList(categoryListsRef.current.get(recipeId), snapshot)) return
          if (typeof server.mainCategory === 'string' && server.mainCategory.trim()) {
            const confirmedSplit = {
              mainCategory: server.mainCategory,
              subCategories: Array.isArray(server.subCategories) ? server.subCategories : split.subCategories,
              dietaryCategories: Array.isArray(server.dietaryCategories)
                ? server.dietaryCategories
                : split.dietaryCategories,
            }
            const confirmed = recipeCategoryNames(confirmedSplit)
            categoryListsRef.current.set(recipeId, confirmed)
            applyCategorySplit(recipeId, confirmedSplit)
          }
          setCategorySaveError('')
        } catch (error) {
          console.error('❌ Error saving categories:', error)
          if (sameCategoryList(categoryListsRef.current.get(recipeId), snapshot)) {
            categoryListsRef.current.set(recipeId, previous)
            applyCategorySplit(
              recipeId,
              partitionRecipeCategories(previous, allowedCategories, dietaryCategories, previous[0])
            )
          }
          setCategorySaveError('Kunne ikke gemme kategorien. Prøv igen.')
        } finally {
          markCategorySaving(recipeId, -1)
        }
      })
    categorySaveChain.current = job
  }

  const toggleRecipeCategory = (recipe: RecipeWithTips, category: string) => {
    const name = category.trim()
    if (!name) return
    const previous = categoryListsRef.current.get(recipe.id) ?? recipeCategoryNames(recipe)
    const next = nextCategoriesAfterToggle(previous, name)
    categoryListsRef.current.set(recipe.id, next)
    const split = partitionRecipeCategories(
      next,
      allowedCategories,
      dietaryCategories,
      recipe.mainCategory
    )
    applyCategorySplit(recipe.id, split)
    setCategorySaveError('')
    enqueueCategorySave(recipe.id, split, next, previous)
  }

  const saveIngredients = async () => {
    if (!selectedRecipe) return

    const isSenseRecipe = selectedRecipe.dietaryCategories?.some(
      (c) => String(c).toLowerCase() === 'sense'
    )

    try {
      setSaving(true)

      let payload: {
        recipeId: string
        ingredients: Recipe['ingredients']
        ingredientGroups?: IngredientGroup[]
      } = {
        recipeId: selectedRecipe.id,
        ingredients: editedIngredients,
      }

      if (
        isSenseRecipe &&
        ingredientSenseGroups.length === editedIngredients.length &&
        editedIngredients.length > 0
      ) {
        const withIds = editedIngredients.map((ing: Record<string, unknown>) => {
          const id =
            typeof ing.id === 'string' && String(ing.id).trim().length > 0
              ? String(ing.id)
              : crypto.randomUUID()
          const rowId =
            typeof ing.rowId === 'string' && String(ing.rowId).trim().length > 0
              ? String(ing.rowId)
              : undefined
          return {
            id,
            ...(rowId ? { rowId } : {}),
            name: String(ing.name ?? ''),
            amount: Number(ing.amount) || 0,
            unit: String(ing.unit ?? ''),
            ...(ing.notes != null && String(ing.notes).trim() !== ''
              ? { notes: String(ing.notes) }
              : {}),
          }
        })
        const built = buildSenseIngredientGroupsFromAssignments(withIds, ingredientSenseGroups)
        if (built && built.length > 0) {
          const flatIngredients = built.flatMap((g) => g.ingredients)
          payload = {
            recipeId: selectedRecipe.id,
            ingredients: flatIngredients,
            ingredientGroups: built,
          }
        }
      }

      const response = await fetch(`/api/admin/recipes?timestamp=${new Date().getTime()}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
        body: JSON.stringify(payload),
        cache: 'no-store',
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        throw new Error(errorData.error || 'Kunne ikke gemme ingredienser')
      }

      await response.json()
      
      // Update local state
      const updatedRecipe = {
        ...selectedRecipe,
        ingredients: payload.ingredients as RecipeWithTips['ingredients'],
        ...(payload.ingredientGroups ? { ingredientGroups: payload.ingredientGroups } : {}),
      }
      setSelectedRecipe(updatedRecipe)
      
      const updatedRecipes = recipes.map(recipe =>
        recipe.id === selectedRecipe.id ? updatedRecipe : recipe
      )
      setRecipes(updatedRecipes)
      
      setEditingIngredients(false)
      setIngredientSenseGroups([])
      console.log('✅ Ingredienser gemt for:', selectedRecipe.title)
      alert('✅ Ingredienser gemt!')
      
    } catch (error) {
      console.error('❌ Error saving ingredients:', error)
      alert('Kunne ikke gemme ingredienser. Prøv igen.')
    } finally {
      setSaving(false)
    }
  }

  const saveInstructions = async () => {
    if (!selectedRecipe) return

    try {
      setSaving(true)
      const response = await fetch(`/api/admin/recipes?timestamp=${new Date().getTime()}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
        body: JSON.stringify({
          recipeId: selectedRecipe.id,
          instructions: editedInstructions
        }),
        cache: 'no-store',
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        throw new Error(errorData.error || 'Kunne ikke gemme instruktioner')
      }

      await response.json()
      
      // Update local state
      const updatedRecipe = { ...selectedRecipe, instructions: editedInstructions }
      setSelectedRecipe(updatedRecipe)
      
      const updatedRecipes = recipes.map(recipe =>
        recipe.id === selectedRecipe.id ? updatedRecipe : recipe
      )
      setRecipes(updatedRecipes)
      
      setEditingInstructions(false)
      console.log('✅ Instruktioner gemt for:', selectedRecipe.title)
      alert('✅ Instruktioner gemt!')
      
    } catch (error) {
      console.error('❌ Error saving instructions:', error)
      alert('Kunne ikke gemme instruktioner. Prøv igen.')
    } finally {
      setSaving(false)
    }
  }

  const saveServings = async () => {
    if (!selectedRecipe) return

    try {
      setSaving(true)
      const normalizedServings = Math.max(1, Math.round(Number(servingsInput) || 1))
      const response = await fetch(`/api/admin/recipes?timestamp=${new Date().getTime()}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
        body: JSON.stringify({
          recipeId: selectedRecipe.id,
          servings: normalizedServings,
        }),
        cache: 'no-store',
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        throw new Error(errorData.error || 'Kunne ikke gemme portioner')
      }

      const updatedRecipe = { ...selectedRecipe, servings: normalizedServings }
      setSelectedRecipe(updatedRecipe)
      setRecipes((prev) => prev.map((r) => (r.id === selectedRecipe.id ? updatedRecipe : r)))
      setServingsInput(normalizedServings)
      setEditingServings(false)
      alert('✅ Portioner gemt!')
    } catch (error) {
      console.error('❌ Error saving servings:', error)
      alert('Kunne ikke gemme portioner. Prøv igen.')
    } finally {
      setSaving(false)
    }
  }

  const rebuildSenseSpisekasse = async () => {
    if (!selectedRecipe?.id) return
    setRebuildingSenseGroups(true)
    try {
      const res = await fetch('/api/admin/recipes/rebuild-sense-groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipeId: selectedRecipe.id }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(
          typeof data.error === 'string' ? data.error : 'Kunne ikke genbygge Sense-grupper'
        )
      }
      const detailRes = await fetch(`/api/admin/recipes/${selectedRecipe.id}?t=${Date.now()}`, {
        cache: 'no-store',
      })
      if (!detailRes.ok) {
        throw new Error('Grupper gemt, men kunne ikke hente opdateret opskrift')
      }
      const full = await detailRes.json()
      const merged: RecipeWithTips = {
        ...full,
        personalTips: selectedRecipe.personalTips,
        scheduledDate: selectedRecipe.scheduledDate,
        scheduledTime: selectedRecipe.scheduledTime,
      }
      setSelectedRecipe(merged)
      setRecipes((prev) => prev.map((r) => (r.id === merged.id ? { ...r, ...merged } : r)))
      setEditedIngredients(merged.ingredients || [])
      alert('Sense-spisekasse-grupper er opdateret.')
    } catch (e) {
      console.error(e)
      alert(e instanceof Error ? e.message : 'Fejl ved genbygning')
    } finally {
      setRebuildingSenseGroups(false)
    }
  }

  const deleteRecipe = async (recipeSlug: string) => {
    try {
      const response = await fetch(`/api/recipes/${recipeSlug}/delete`, {
        method: 'DELETE'
      })
      
      const data = await response.json()
      
      if (data.success) {
        alert(`✅ ${data.message}`)
        // Reload recipes and go back to list
        await loadRecipes()
        selectedRecipeIdRef.current = null
        setSelectedRecipe(null)
      } else {
        alert(`❌ Error: ${data.error}`)
      }
    } catch (error) {
      console.error('Error deleting recipe:', error)
      alert(`❌ Network Error: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
  }

  const generateAITips = async (recipe: RecipeWithTips) => {
    try {
      const response = await fetch('/api/ai/generate-tips', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: recipe.title,
          description: recipe.description,
          difficulty: recipe.difficulty,
          totalTime: recipe.totalTime,
          dietaryCategories: recipe.dietaryCategories || [],
          ingredients: recipe.ingredients || [],
          instructions: recipe.instructions || [],
        }),
      })

      if (!response.ok) {
        throw new Error('Kunne ikke generere AI tips')
      }

      const data = await response.json()
      setPersonalTips(data.tips)
      setEditingTips(true) // Åbn redigering så brugeren kan tilpasse
      
      console.log('✅ AI tips genereret for:', recipe.title)
      
    } catch (error) {
      console.error('❌ Error generating AI tips:', error)
      alert('Kunne ikke generere AI tips. Prøv igen.')
    }
  }

  const scheduleRecipe = async (recipeId: string, date: string, time: string) => {
    try {
      setIsScheduling(true)
      setScheduleSuccess(false)
      
      // Find recipe slug
      const recipe = recipes.find(r => r.id === recipeId)
      if (!recipe) return

      console.log('📅 Scheduling recipe:', { recipeId, date, time })

      // Opdater status i database via API
      const response = await fetch(`/api/recipes/${recipe.slug}/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          status: 'scheduled',
          scheduledDate: date,
          scheduledTime: time
        }),
      })

      if (!response.ok) {
        throw new Error('Kunne ikke opdatere status')
      }

      // Opdater local state
      const newSchedules = schedules.map(schedule => 
        schedule.recipeId === recipeId 
          ? { ...schedule, scheduledDate: new Date(date), status: 'scheduled' as const }
          : schedule
      )
      setSchedules(newSchedules)
      
      // Opdater recipe status i recipes array
      const updatedRecipes = recipes.map(r => 
        r.id === recipeId ? { ...r, status: 'scheduled' as const } : r
      )
      setRecipes(updatedRecipes)
      
      setScheduleSuccess(true)
      console.log('✅ Status opdateret til scheduled for:', recipe.title, 'at', time)
      
      // Reset success message after 3 seconds
      setTimeout(() => {
        setScheduleSuccess(false)
      }, 3000)
      
    } catch (error) {
      console.error('❌ Error updating status:', error)
      alert('Kunne ikke opdatere status. Prøv igen.')
    } finally {
      setIsScheduling(false)
    }
  }

  const publishRecipeNow = async (recipeId: string) => {
    try {
      const recipe = recipes.find(r => r.id === recipeId)
      if (!recipe) return

      // Opdater status til published i database
      const response = await fetch(`/api/recipes/${recipe.slug}/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          status: 'published',
          scheduledDate: null,
          scheduledTime: null
        }),
      })

      if (!response.ok) {
        throw new Error('Kunne ikke udgive opskrift')
      }

      // Opdater local state
      const updatedRecipes = recipes.map(r => 
        r.id === recipeId ? { 
          ...r, 
          status: 'published' as const,
          publishedAt: r.publishedAt || new Date(),
          scheduledDate: undefined,
          scheduledTime: undefined
        } : r
      )
      setRecipes(updatedRecipes)

      const updatedSchedules = schedules.map(schedule => 
        schedule.recipeId === recipeId 
          ? { ...schedule, status: 'published' as const }
          : schedule
      )
      setSchedules(updatedSchedules)
      
      // Update selected recipe if it's the one being published
      if (selectedRecipe && selectedRecipe.id === recipeId) {
        setSelectedRecipe({
          ...selectedRecipe,
          status: 'published' as const,
          publishedAt: selectedRecipe.publishedAt || new Date(),
          scheduledDate: undefined,
          scheduledTime: undefined
        })
      }
      
      console.log('✅ Opskrift udgivet nu:', recipe.title)
      
    } catch (error) {
      console.error('❌ Error publishing recipe:', error)
      alert('Kunne ikke udgive opskrift. Prøv igen.')
    }
  }

  const availableFilterCategories = useMemo(() => {
    const set = new Set<string>()
    for (const recipe of recipes) {
      if (recipe.mainCategory?.trim()) set.add(recipe.mainCategory.trim())
      for (const c of recipe.subCategories || []) {
        if (c?.trim()) set.add(c.trim())
      }
      for (const c of recipe.dietaryCategories || []) {
        if (c?.trim()) set.add(c.trim())
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'da'))
  }, [recipes])

  const filteredRecipes = recipes.filter(recipe => {
    if (statusFilter !== 'all' && recipe.status !== statusFilter) return false

    const search = searchFilter.trim().toLowerCase()
    if (search) {
      const haystack = [
        recipe.title || '',
        recipe.slug || '',
        recipe.description || '',
        recipe.mainCategory || '',
        ...(recipe.subCategories || []),
        ...(recipe.dietaryCategories || []),
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(search)) return false
    }

    if (categoryFilter !== 'all') {
      const recipeCategories = [
        recipe.mainCategory || '',
        ...(recipe.subCategories || []),
        ...(recipe.dietaryCategories || []),
      ]
        .map((c) => c.trim())
        .filter(Boolean)
      if (!recipeCategories.includes(categoryFilter)) return false
    }

    const hasTips = Boolean(recipe.personalTips?.trim())
    if (tipsFilter === 'with' && !hasTips) return false
    if (tipsFilter === 'without' && hasTips) return false

    if (qualityFilter === 'missing-image' && Boolean(recipe.imageUrl?.trim())) return false
    if (qualityFilter === 'missing-description' && Boolean(recipe.description?.trim())) return false
    if (qualityFilter === 'missing-categories') {
      const hasAnyCategory = Boolean(
        recipe.mainCategory?.trim() ||
          (recipe.subCategories && recipe.subCategories.length > 0) ||
          (recipe.dietaryCategories && recipe.dietaryCategories.length > 0)
      )
      if (hasAnyCategory) return false
    }
    if (qualityFilter === 'ai-missing-lunch') {
      const author = (recipe.author || '').toLowerCase()
      if (!author.includes('ai')) return false
      if (recipeHasCategory(recipe, 'Frokost')) return false
    }

    return true
  }).sort((a, b) => comparePublishingRecipes(listSort, a, b))

  const quickMealSet = new Set<string>(QUICK_MEAL_CATEGORIES)
  const topicCategories = allowedCategories.filter(
    (category) => !quickMealSet.has(category) && !dietaryCategories.includes(category)
  )
  const knownCategoryNames = new Set<string>([
    ...QUICK_MEAL_CATEGORIES.flatMap((meal) => categoryAliases(meal)),
    ...allowedCategories,
    ...dietaryCategories,
  ])
  const extraCategories = categories.filter((category) => !knownCategoryNames.has(category))

  const handleBulkNutritionRecalculation = async (offset = nutritionBatchOffset) => {
    try {
      setNutritionBatchRunning(true)
      const response = await fetch('/api/recalculate-nutrition-bulk', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ limit: nutritionBatchSize, offset }),
      })

      if (!response.ok) {
        throw new Error('Kunne ikke genberegne ernærings-batch')
      }

      const data = await response.json()
      setNutritionBatchResult(data.results)
      setNutritionBatchOffset(data.results?.nextOffset ?? offset + nutritionBatchSize)
      loadRecipes()
    } catch (error) {
      console.error('❌ Error batch nutrition recalculation:', error)
      alert(`❌ Fejl ved ernærings-batch: ${error instanceof Error ? error.message : 'Ukendt fejl'}`)
    } finally {
      setNutritionBatchRunning(false)
    }
  }

  const handleImageUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file || !selectedRecipe) return

    try {
      setSaving(true)
      
      // Upload image to the existing upload endpoint
      const formData = new FormData()
      formData.append('image', file)
      formData.append('recipeId', selectedRecipe.id)
      formData.append('recipeTitle', selectedRecipe.title)

      const response = await fetch('/api/admin/upload-recipe-image', {
        method: 'POST',
        body: formData,
      })

      const data = await response.json().catch(() => ({}))

      if (!response.ok || data?.success === false) {
        const message =
          (data && (data.error || data.details)) || 'Kunne ikke uploade billede'
        throw new Error(message)
      }

      if (!data?.recipeUpdated) {
        // Backend persists imageUrl when recipeId is real. If we got back a URL
        // but no DB update happened, tell the user instead of silently lying.
        throw new Error('Billede uploadet, men opskriften blev ikke opdateret')
      }

      const updatedRecipe = {
        ...selectedRecipe,
        imageUrl: data.imageUrl,
        imageAlt: `${selectedRecipe.title} - Functional Foods`,
      }

      setSelectedRecipe(updatedRecipe)
      setRecipes((prev) =>
        prev.map((recipe) =>
          recipe.id === selectedRecipe.id ? updatedRecipe : recipe
        )
      )

      alert('✅ Billede opdateret og gemt på opskriften!')

      // Reload from DB to confirm the persisted state matches what we show
      void loadRecipes()

    } catch (error) {
      console.error('Error uploading image:', error)
      const message = error instanceof Error ? error.message : 'Ukendt fejl'
      alert(`❌ ${message}. Prøv igen.`)
    } finally {
      setSaving(false)
      // Reset the file input so the same filename can be uploaded again if needed
      const input = document.getElementById('image-upload') as HTMLInputElement | null
      if (input) input.value = ''
    }
  }

  if (checking) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-gray-600">Tjekker admin rettigheder...</p>
        </div>
      </div>
    )
  }

  if (!isAdmin) {
    return null // Will redirect via useAdminAuth
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-gray-600">Indlæser opskrifter...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
        {/* Header */}
        <div className="flex justify-between items-start">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Publishing Administration</h1>
            <p className="mt-2 text-gray-600">
              Planlæg udgivelse af opskrifter, tilføj personlige tips og administrer publishing status.
            </p>
          </div>
          <div className="flex space-x-3">
            <a
              href="/admin/publishing/create"
              className="inline-flex items-center px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
            >
              <Pencil className="w-4 h-4 mr-2" />
              Opret AI opskrift
            </a>
            <a
              href="/admin/publishing/create-manual"
              className="inline-flex items-center px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors"
            >
              <Pencil className="w-4 h-4 mr-2" />
              Opret opskrift
            </a>
          </div>
        </div>

        {/* Status Filter */}
        <div className="bg-white shadow rounded-lg p-4">
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setStatusFilter('published')}
              className={`px-3 py-2 text-sm font-medium rounded-md ${
                statusFilter === 'published'
                  ? 'bg-blue-100 text-blue-700'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              Udgivne ({recipes.filter(r => r.status === 'published').length})
            </button>
            <button
              onClick={() => setStatusFilter('draft')}
              className={`px-3 py-2 text-sm font-medium rounded-md ${
                statusFilter === 'draft'
                  ? 'bg-blue-100 text-blue-700'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              Kladder ({recipes.filter(r => r.status === 'draft').length})
            </button>
            <button
              onClick={() => setStatusFilter('scheduled')}
              className={`px-3 py-2 text-sm font-medium rounded-md ${
                statusFilter === 'scheduled'
                  ? 'bg-blue-100 text-blue-700'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              Planlagte ({recipes.filter(r => r.status === 'scheduled').length})
            </button>
            <button
              onClick={() => setStatusFilter('all')}
              className={`px-3 py-2 text-sm font-medium rounded-md ${
                statusFilter === 'all'
                  ? 'bg-blue-100 text-blue-700'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              Alle ({recipes.length})
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Sortering</label>
              <select
                value={listSort}
                onChange={(e) => {
                  const next = e.target.value === 'updatedAt' ? 'updatedAt' : 'publishedAt'
                  setListSort(next)
                  void loadRecipes(next, { silent: true })
                }}
                className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="publishedAt">Senest udgivet</option>
                <option value="updatedAt">Sidst ændret</option>
              </select>
            </div>
            <p className="pb-2 text-xs text-gray-500">
              Senest udgivet følger udgivelsestidspunktet. Sidst ændret følger seneste redigering, ikke sidevisninger.
            </p>
          </div>

          {/* Advanced filters */}
          <div className="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
            <div className="xl:col-span-2">
              <label className="block text-xs font-medium text-gray-600 mb-1">Søg</label>
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Søg i titel, slug, beskrivelse, kategori..."
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Kategori</label>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="all">Alle kategorier</option>
                {availableFilterCategories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Tips</label>
              <select
                value={tipsFilter}
                onChange={(e) => setTipsFilter(e.target.value as 'all' | 'with' | 'without')}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="all">Alle</option>
                <option value="with">Kun med tips</option>
                <option value="without">Kun uden tips</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Kvalitet</label>
              <select
                value={qualityFilter}
                onChange={(e) => setQualityFilter(e.target.value as QualityFilter)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="all">Alle</option>
                <option value="missing-image">Mangler billede</option>
                <option value="missing-description">Mangler beskrivelse</option>
                <option value="missing-categories">Mangler kategori</option>
                <option value="ai-missing-lunch">AI uden frokost</option>
              </select>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-600">
              Viser {filteredRecipes.length} af {recipes.length} opskrifter
            </p>
            <button
              onClick={() => {
                setSearchFilter('')
                setCategoryFilter('all')
                setTipsFilter('all')
                setQualityFilter('all')
                setStatusFilter('all')
                setListSort('publishedAt')
                void loadRecipes('publishedAt', { silent: true })
              }}
              className="px-3 py-1.5 rounded-md border border-gray-300 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              Nulstil filtre
            </button>
          </div>
          
          {/* Bulk Nutrition Recalculation */}
          <div className="mt-4 p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
            <h4 className="text-sm font-medium text-yellow-900 mb-2">🧪 Batch-opdatering af ernæring</h4>
            <p className="text-xs text-yellow-700 mb-3">
              Genberegn mikro og makro ernæring med den samme Frida-logik som enkeltknappen. Kør 25 eller 50
              opskrifter ad gangen for at undgå timeouts.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs font-medium text-yellow-900">
                Batch-størrelse
                <select
                  value={nutritionBatchSize}
                  onChange={(e) => setNutritionBatchSize(Number(e.target.value) as 25 | 50)}
                  disabled={nutritionBatchRunning}
                  className="mt-1 block rounded-md border border-yellow-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                </select>
              </label>
              <label className="text-xs font-medium text-yellow-900">
                Start fra offset
                <input
                  type="number"
                  min={0}
                  value={nutritionBatchOffset}
                  onChange={(e) => setNutritionBatchOffset(Math.max(0, Number(e.target.value) || 0))}
                  disabled={nutritionBatchRunning}
                  className="mt-1 block w-28 rounded-md border border-yellow-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                />
              </label>
              <button
                type="button"
                onClick={() => handleBulkNutritionRecalculation(nutritionBatchOffset)}
                disabled={nutritionBatchRunning}
                className="bg-yellow-600 text-white px-4 py-2 rounded-md text-sm hover:bg-yellow-700 disabled:opacity-60"
              >
                {nutritionBatchRunning
                  ? 'Genberegner…'
                  : `🔄 Kør næste ${nutritionBatchSize} opskrifter`}
              </button>
              <button
                type="button"
                onClick={() => {
                  setNutritionBatchOffset(0)
                  setNutritionBatchResult(null)
                }}
                disabled={nutritionBatchRunning}
                className="rounded-md border border-yellow-300 bg-white px-4 py-2 text-sm text-yellow-900 hover:bg-yellow-100 disabled:opacity-60"
              >
                Nulstil
              </button>
            </div>
            {nutritionBatchResult && (
              <div className="mt-3 rounded-md bg-white/70 p-3 text-xs text-yellow-900">
                <p className="font-medium">
                  Sidste batch: {nutritionBatchResult.success} ok, {nutritionBatchResult.errors} fejl,
                  {' '}offset {nutritionBatchResult.offset} → {nutritionBatchResult.nextOffset}
                  {' '}af {nutritionBatchResult.totalRecipes}
                </p>
                {nutritionBatchResult.hasMore ? (
                  <p className="mt-1">Næste klik fortsætter fra offset {nutritionBatchResult.nextOffset}.</p>
                ) : (
                  <p className="mt-1 font-semibold text-green-700">Alle opskrifter er behandlet.</p>
                )}
                {nutritionBatchResult.details && nutritionBatchResult.details.length > 0 && (
                  <div className="mt-2 max-h-40 overflow-y-auto space-y-1">
                    {nutritionBatchResult.details.slice(0, 10).map((detail) => (
                      <div key={detail.recipeId} className={detail.status === 'success' ? 'text-green-800' : 'text-red-700'}>
                        {detail.status === 'success' ? '✓' : '✗'} {detail.title}
                        {detail.status === 'success' && detail.matchedIngredients != null
                          ? ` (${detail.matchedIngredients}/${detail.totalIngredients}, ${detail.calories ?? '?'} kcal)`
                          : ` — ${detail.message}`}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Recipe List */}
          <div className="lg:col-span-1">
            <div className="bg-white shadow rounded-lg">
              <div className="px-4 py-5 sm:p-6">
                <h3 className="text-lg leading-6 font-medium text-gray-900 mb-4">
                  Opskrifter ({filteredRecipes.length})
                </h3>
                <div className="space-y-2 max-h-[70vh] overflow-y-auto">
                  {filteredRecipes.map((recipe) => (
                    <div
                      key={recipe.id}
                      onClick={() => handleRecipeSelect(recipe)}
                      className={`p-3 rounded-md cursor-pointer border transition-colors ${
                        selectedRecipe?.id === recipe.id
                          ? 'border-blue-500 bg-blue-50'
                          : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {recipe.title}
                          </p>
                          <p className="text-xs text-gray-500">
                            Status: {recipe.status === 'published' ? 'Udgivet' :
                                     recipe.status === 'scheduled' ? 'Planlagt' : 'Kladde'}
                            {(() => {
                              const stamp = listSort === 'publishedAt'
                                ? publishedSortKey(recipe)
                                : recipeTimestamp(recipe.updatedAt)
                              const label = formatAdminListDate(stamp)
                              if (!label) return null
                              return ` · ${listSort === 'publishedAt' ? 'Udgivet' : 'Ændret'} ${label}`
                            })()}
                          </p>
                        </div>
                        <div className="ml-2 flex items-center gap-2">
                          {recipe.personalTips && (
                            <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800">
                              💡 Tips
                            </span>
                          )}
                          {/* Nutrition recalculation for drafts */}
                          {recipe.status === 'draft' && (
                            <div onClick={(e) => e.stopPropagation()}>
                              <RecipeNutritionRecalculator
                                recipeId={recipe.id}
                                recipeName={recipe.title}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
                        {QUICK_MEAL_CATEGORIES.map((meal) => (
                          <CategoryChip
                            key={meal}
                            label={quickMealLabel(meal)}
                            tone="meal"
                            active={recipeHasCategory(recipe, meal)}
                            onClick={() => toggleRecipeCategory(recipe, meal)}
                          />
                        ))}
                        {savingCategoryIds.has(recipe.id) && (
                          <span className="self-center text-xs text-gray-500">Gemmer…</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Recipe Details */}
          <div className="lg:col-span-2">
            {selectedRecipe ? (
              <div className="bg-white shadow rounded-lg">
                <div className="px-4 py-5 sm:p-6">
                  <div className="mb-6">
                    <h3 className="text-lg font-medium text-gray-900 mb-2">
                      {selectedRecipe.title}
                    </h3>
                    
                    {/* Beskrivelse sektion */}
                    <div className="mb-4">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-md font-medium text-gray-900">Beskrivelse</h4>
                        {!editingDescription && (
                          <button
                            onClick={() => setEditingDescription(true)}
                            className="text-blue-600 hover:text-blue-700 text-sm"
                          >
                            Rediger
                          </button>
                        )}
                      </div>
                      
                      {editingDescription ? (
                        <div>
                          <textarea
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Skriv beskrivelsen af opskriften..."
                            className="w-full h-24 p-3 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                          />
                          <div className="flex gap-3 mt-3">
                            <button
                              onClick={saveDescription}
                              className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700"
                            >
                              Gem beskrivelse
                            </button>
                            <button
                              onClick={() => {
                                setEditingDescription(false)
                                setDescription(selectedRecipe.description || '')
                              }}
                              className="bg-gray-300 text-gray-700 px-4 py-2 rounded-md hover:bg-gray-400"
                            >
                              Annuller
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm text-gray-600">
                          {description || 'Ingen beskrivelse endnu. Klik "Rediger" for at tilføje.'}
                        </p>
                      )}
                    </div>

                    {/* Billede sektion */}
                    <div className="mb-4">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-md font-medium text-gray-900">Billede</h4>
                        <button
                          onClick={() => document.getElementById('image-upload')?.click()}
                          className="text-blue-600 hover:text-blue-700 text-sm"
                        >
                          Skift billede
                        </button>
                      </div>
                      
                      <div className="flex items-center gap-4">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewImage({
                              src: selectedRecipe.imageUrl || '/images/recipe-placeholder.jpg',
                              alt: selectedRecipe.imageAlt || selectedRecipe.title,
                            })
                          }
                          className="shrink-0 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                          title="Vis billedet stort"
                        >
                          <img
                            src={selectedRecipe.imageUrl || '/images/recipe-placeholder.jpg'}
                            alt={selectedRecipe.imageAlt || selectedRecipe.title}
                            className="w-24 h-24 object-cover rounded-lg border border-gray-200"
                          />
                        </button>
                        <div className="flex-1">
                          <p className="text-sm text-gray-600">
                            <strong>URL:</strong> {selectedRecipe.imageUrl || 'Ingen billede'}
                          </p>
                          <p className="text-sm text-gray-600">
                            <strong>Alt tekst:</strong> {selectedRecipe.imageAlt || 'Ingen alt tekst'}
                          </p>
                        </div>
                      </div>
                      
                      <input
                        id="image-upload"
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handleImageUpload}
                      />
                    </div>

                    {/* Kategorier/Tags sektion */}
                    <div className="mb-4">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-md font-medium text-gray-900">Kategorier/Tags</h4>
                        {savingCategoryIds.has(selectedRecipe.id) ? (
                          <span className="text-xs text-gray-500">Gemmer…</span>
                        ) : (
                          <span className="text-xs text-gray-500">Klik sætter på. Klik igen fjerner. Gemmes med det samme.</span>
                        )}
                      </div>
                      {categorySaveError && (
                        <p className="mb-2 text-sm text-red-700">{categorySaveError}</p>
                      )}
                      <div className="space-y-3">
                        <div>
                          <p className="mb-1 text-xs font-medium text-gray-500">Måltid</p>
                          <div className="flex flex-wrap gap-1.5">
                            {QUICK_MEAL_CATEGORIES.map((meal) => (
                              <CategoryChip
                                key={meal}
                                label={quickMealLabel(meal)}
                                tone="meal"
                                active={listHasCategory(categories, meal)}
                                onClick={() => toggleRecipeCategory(selectedRecipe, meal)}
                              />
                            ))}
                          </div>
                        </div>
                        {topicCategories.length > 0 && (
                          <div>
                            <p className="mb-1 text-xs font-medium text-gray-500">Kategorier</p>
                            <div className="flex flex-wrap gap-1.5">
                              {topicCategories.map((category) => (
                                <CategoryChip
                                  key={category}
                                  label={category}
                                  tone="topic"
                                  active={categories.includes(category)}
                                  onClick={() => toggleRecipeCategory(selectedRecipe, category)}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                        {dietaryCategories.length > 0 && (
                          <div>
                            <p className="mb-1 text-xs font-medium text-gray-500">Kost</p>
                            <div className="flex flex-wrap gap-1.5">
                              {dietaryCategories.map((category) => (
                                <CategoryChip
                                  key={category}
                                  label={category}
                                  tone="diet"
                                  active={categories.includes(category)}
                                  onClick={() => toggleRecipeCategory(selectedRecipe, category)}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                        {extraCategories.length > 0 && (
                          <div>
                            <p className="mb-1 text-xs font-medium text-gray-500">Andre på opskriften</p>
                            <div className="flex flex-wrap gap-1.5">
                              {extraCategories.map((category) => (
                                <CategoryChip
                                  key={category}
                                  label={category}
                                  tone="topic"
                                  active
                                  onClick={() => toggleRecipeCategory(selectedRecipe, category)}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Ingredienser og Fremgangsmåde */}
                    <div className="mb-4">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-md font-medium text-gray-900">Ingredienser & Fremgangsmåde</h4>
                        <div className="flex gap-2">
                          <button
                            onClick={() => {
                              const ings = selectedRecipe.ingredients || []
                              setEditedIngredients(ings)
                              const sense = selectedRecipe.dietaryCategories?.some(
                                (c) => String(c).toLowerCase() === 'sense'
                              )
                              if (sense) {
                                if (ings.length > 0) {
                                  if (
                                    recipeHasSenseSpisekasse(selectedRecipe) &&
                                    selectedRecipe.ingredientGroups?.length
                                  ) {
                                    setIngredientSenseGroups(
                                      senseGroupAssignmentsFromRecipeGroups(
                                        ings,
                                        selectedRecipe.ingredientGroups
                                      )
                                    )
                                  } else {
                                    setIngredientSenseGroups(
                                      inferSenseGroupLabelsInListOrder(
                                        ings.map((i: { name: string; amount: number; unit: string; notes?: string | null }) => ({
                                          name: i.name,
                                          amount: Number(i.amount) || 0,
                                          unit: i.unit,
                                          notes: i.notes ?? null,
                                        }))
                                      )
                                    )
                                  }
                                } else {
                                  setIngredientSenseGroups([])
                                }
                              } else {
                                setIngredientSenseGroups([])
                              }
                              setEditingIngredients(true)
                            }}
                            className="text-blue-600 hover:text-blue-700 text-sm"
                          >
                            Rediger ingredienser
                          </button>
                          <button
                            onClick={() => {
                              const ingredients = collectRecipeIngredients(selectedRecipe)
                              setEditedInstructions(
                                instructionsForAdminEdit(
                                  selectedRecipe.instructions || [],
                                  ingredients
                                )
                              )
                              setEditingInstructions(true)
                            }}
                            className="text-blue-600 hover:text-blue-700 text-sm"
                          >
                            Rediger fremgangsmåde
                          </button>
                        </div>
                      </div>
                      <div className="mt-3 grid grid-cols-1 lg:grid-cols-2 gap-4 text-sm text-gray-800">
                        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                          <p className="font-medium text-gray-900 mb-2">
                            Ingredienser ({collectRecipeIngredients(selectedRecipe).length})
                          </p>
                          {recipeHasSenseSpisekasse(selectedRecipe) &&
                          selectedRecipe.ingredientGroups?.length ? (
                            <div className="space-y-3">
                              {selectedRecipe.ingredientGroups.map((group, gi) => (
                                <div key={group.id || group.name || gi}>
                                  <p className="text-xs font-semibold uppercase tracking-wide text-purple-800 mb-1">
                                    {group.name}
                                  </p>
                                  <ol className="space-y-1 list-decimal list-inside">
                                    {(group.ingredients || []).map((ing, ii) => (
                                      <li key={ing.rowId || ing.id || `${gi}-${ii}`}>
                                        {formatPublishingIngredientLine(ing)}
                                      </li>
                                    ))}
                                  </ol>
                                </div>
                              ))}
                            </div>
                          ) : collectRecipeIngredients(selectedRecipe).length > 0 ? (
                            <ol className="space-y-1 list-decimal list-inside">
                              {collectRecipeIngredients(selectedRecipe).map((ing, i) => (
                                <li key={ing.rowId || ing.id || i}>{formatPublishingIngredientLine(ing)}</li>
                              ))}
                            </ol>
                          ) : (
                            <p className="text-gray-500 italic">Ingen ingredienser.</p>
                          )}
                        </div>
                        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                          <p className="font-medium text-gray-900 mb-2">
                            Fremgangsmåde ({selectedRecipe.instructions?.length || 0})
                          </p>
                          {selectedRecipe.instructions?.length ? (
                            <ol className="space-y-2">
                              {selectedRecipe.instructions.map((step, i) => (
                                <li key={step.id || i} className="flex gap-2">
                                  <span className="flex-shrink-0 w-5 h-5 mt-0.5 rounded-full bg-blue-100 text-blue-700 text-xs font-semibold flex items-center justify-center">
                                    {step.stepNumber || i + 1}
                                  </span>
                                  <span className="leading-relaxed">
                                    {expandIngredientTagsInInstruction(
                                      step.instruction,
                                      collectRecipeIngredients(selectedRecipe)
                                    )}
                                  </span>
                                </li>
                              ))}
                            </ol>
                          ) : (
                            <p className="text-gray-500 italic">Ingen trin.</p>
                          )}
                        </div>
                      </div>
                      {selectedRecipe.dietaryCategories?.some(
                        (c) => String(c).toLowerCase() === 'sense'
                      ) &&
                        !recipeHasSenseSpisekasse(selectedRecipe) && (
                          <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                            <p className="mb-2">
                              Denne Sense-opskrift mangler <strong>ingredientGroups</strong> (spisekassen).
                              At fjerne og tilføje Sense igen opdaterer kun tags — ikke gruppestrukturen.
                            </p>
                            <button
                              type="button"
                              onClick={rebuildSenseSpisekasse}
                              disabled={rebuildingSenseGroups}
                              className="rounded-md bg-amber-700 px-3 py-1.5 text-white hover:bg-amber-800 disabled:opacity-50"
                            >
                              {rebuildingSenseGroups ? 'Genbygger…' : 'Genbyg Sense-spisekasse fra ingrediensliste'}
                            </button>
                          </div>
                        )}
                    </div>

                    {/* Portioner */}
                    <div className="mb-4">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-md font-medium text-gray-900">Portioner</h4>
                        {!editingServings && (
                          <button
                            onClick={() => setEditingServings(true)}
                            className="text-blue-600 hover:text-blue-700 text-sm"
                          >
                            Rediger
                          </button>
                        )}
                      </div>

                      {editingServings ? (
                        <div className="flex items-center gap-3">
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={servingsInput}
                            onChange={(e) => setServingsInput(Math.max(1, Number(e.target.value) || 1))}
                            className="w-24 p-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                          />
                          <button
                            onClick={saveServings}
                            disabled={saving}
                            className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 disabled:opacity-50"
                          >
                            {saving ? 'Gemmer...' : 'Gem'}
                          </button>
                          <button
                            onClick={() => {
                              setEditingServings(false)
                              setServingsInput(Math.max(1, Math.round(Number(selectedRecipe.servings) || 1)))
                            }}
                            className="bg-gray-300 text-gray-700 px-4 py-2 rounded-md hover:bg-gray-400"
                          >
                            Annuller
                          </button>
                        </div>
                      ) : (
                        <p className="text-sm text-gray-600">{selectedRecipe.servings || 1} portioner</p>
                      )}
                    </div>

                    <div className="flex gap-2">
                      {(selectedRecipe.status === 'draft' || selectedRecipe.status === 'scheduled') && (
                        <button
                          onClick={() => publishRecipeNow(selectedRecipe.id)}
                          className="bg-green-600 text-white px-4 py-2 rounded-md hover:bg-green-700 text-sm"
                        >
                          🚀 Udgiv nu
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Personal Tips Section */}
                  <div className="border-t border-gray-200 pt-6 mb-6">
                    <div className="flex items-center justify-between mb-4">
                      <h4 className="text-md font-medium text-gray-900">Mine tips til opskriften</h4>
                      <div className="flex gap-2">
                        <button
                          onClick={() => generateAITips(selectedRecipe)}
                          className="bg-purple-600 text-white px-3 py-1 rounded-md hover:bg-purple-700 text-sm"
                        >
                          🤖 AI Tips
                        </button>
                        {!editingTips && (
                          <button
                            onClick={() => setEditingTips(true)}
                            className="text-blue-600 hover:text-blue-700 text-sm"
                          >
                            Rediger
                          </button>
                        )}
                      </div>
                    </div>
                    
                    {editingTips ? (
                      <div>
                        <textarea
                          value={personalTips}
                          onChange={(e) => setPersonalTips(e.target.value)}
                          placeholder="Skriv dine personlige tips, erfaringer og variationer til denne opskrift..."
                          className="w-full h-32 p-3 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                        />
                        <div className="flex gap-3 mt-3">
                          <button
                            onClick={savePersonalTips}
                            className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700"
                          >
                            Gem tips
                          </button>
                          <button
                            onClick={() => {
                              setEditingTips(false)
                              setPersonalTips(selectedRecipe.personalTips || '')
                            }}
                            className="bg-gray-300 text-gray-700 px-4 py-2 rounded-md hover:bg-gray-400"
                          >
                            Annuller
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bg-gray-50 p-4 rounded-md">
                        {personalTips ? (
                          <div className="whitespace-pre-wrap text-gray-700">{personalTips}</div>
                        ) : (
                          <p className="text-gray-500 italic">Ingen personlige tips endnu. Klik "Rediger" for at tilføje eller "AI Tips" for at generere.</p>
                        )}
                      </div>
                    )}

                    {/* Go to Recipe Button */}
                    <div className="mt-4">
                      <a
                        href={`/opskrift/${selectedRecipe.slug}`}
                        target="_blank"
                        className="inline-flex items-center px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
                      >
                        <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                        Gå til opskrift
                      </a>
                    </div>

                    {/* Nutrition Recalculator */}
                    <div className="mt-4 p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
                      <h4 className="text-sm font-medium text-yellow-900 mb-2">🧪 Ernæring</h4>
                      <p className="text-xs text-yellow-700 mb-3">
                        Genberegn mikro og makro ernæring baseret på ingredienser
                      </p>
                      <RecipeNutritionRecalculator 
                        recipeId={selectedRecipe.id} 
                        recipeName={selectedRecipe.title}
                      />

                      <div className="mt-4">
                        <FridaIngredientMatchStatus recipeSlug={selectedRecipe.slug || selectedRecipe.id} />
                      </div>
                      
                      {/* Dagligvarer / produktmatch (ikke Frida) */}
                      <div className="mt-4">
                        <IngredientMatchesBox recipeSlug={selectedRecipe.slug || selectedRecipe.id} />
                      </div>
                    </div>

                    {/* Slot Scheduler */}
                    <div className="mt-4">
                      <SlotScheduler 
                        recipeId={selectedRecipe.id}
                        recipeTitle={selectedRecipe.title}
                        showNextSlotOnly={true}
                        onSlotAssigned={(slot) => {
                          // Update local state when slot is assigned
                          const updatedRecipes = recipes.map(r => 
                            r.id === selectedRecipe.id 
                              ? { ...r, status: 'scheduled' as const, scheduledDate: new Date(slot.date), scheduledTime: slot.time }
                              : r
                          )
                          setRecipes(updatedRecipes)
                          setSelectedRecipe({ ...selectedRecipe, status: 'scheduled' as const, scheduledDate: new Date(slot.date), scheduledTime: slot.time })
                        }}
                      />
                    </div>
                  </div>

                  <div className="border-t border-gray-200 pt-6">
                    <h3 className="text-lg font-medium text-gray-900 mb-4">Planlæg udgivelse</h3>
                    
                    {/* Delete Recipe Button */}
                    <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg">
                      <h4 className="text-sm font-medium text-red-900 mb-2">⚠️ Slet Opskrift</h4>
                      <p className="text-xs text-red-700 mb-3">
                        Dette vil permanent slette opskriften og alle tilhørende data
                      </p>
                      <button
                        onClick={() => {
                          if (confirm(`⚠️ ADVARSEL: Dette vil permanent slette opskriften "${selectedRecipe.title}" og alle tilhørende ingredienser og matches!\n\nEr du sikker på at du vil fortsætte?`)) {
                            deleteRecipe(selectedRecipe.slug)
                          }
                        }}
                        className="bg-red-600 text-white px-4 py-2 rounded-md text-sm hover:bg-red-700"
                      >
                        Slet Opskrift Permanent
                      </button>
                    </div>
                    
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          Vælg dato
                        </label>
                        <input
                          type="date"
                          min={new Date().toISOString().split('T')[0]}
                          value={selectedDate}
                          onChange={(e) => {
                            const newDate = e.target.value
                            setSelectedDate(newDate)
                            if (newDate) {
                              scheduleRecipe(selectedRecipe.id, newDate, selectedTime)
                            }
                          }}
                          className="w-full p-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          Vælg tidspunkt
                        </label>
                        <input
                          type="time"
                          value={selectedTime}
                          onChange={(e) => {
                            const newTime = e.target.value
                            setSelectedTime(newTime)
                            // Gem tidspunktet automatisk hvis der allerede er planlagt en dato
                            const existingSchedule = schedules.find(s => s.recipeId === selectedRecipe.id)
                            if (existingSchedule?.scheduledDate) {
                              scheduleRecipe(selectedRecipe.id, existingSchedule.scheduledDate.toISOString().split('T')[0], newTime)
                            }
                          }}
                          className="w-full p-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                        />
                      </div>
                    </div>

                    {/* Gem planlægning knap */}
                    <div className="mt-4">
                      <button
                        onClick={() => {
                          if (selectedRecipe && selectedDate) {
                            scheduleRecipe(selectedRecipe.id, selectedDate, selectedTime)
                          }
                        }}
                        disabled={!selectedDate || isScheduling}
                        className={`px-4 py-2 rounded-md flex items-center justify-center ${
                          selectedDate && !isScheduling
                            ? 'bg-green-600 text-white hover:bg-green-700' 
                            : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                        }`}
                      >
                        {isScheduling ? (
                          <>
                            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                            Gemmer...
                          </>
                        ) : scheduleSuccess ? (
                          <>
                            ✅ Gemet!
                          </>
                        ) : (
                          <>
                            💾 Gem planlægning
                          </>
                        )}
                      </button>
                      <p className="text-xs text-gray-500 mt-1">
                        {selectedDate 
                          ? `Vil gemme: ${selectedDate} kl. ${selectedTime}`
                          : 'Vælg en dato først'
                        }
                      </p>
                      {scheduleSuccess && (
                        <p className="text-xs text-green-600 mt-1">
                          ✅ Planlægning gemt! Opskriften vil blive udgivet automatisk.
                        </p>
                      )}
                    </div>

                    {schedules.find(s => s.recipeId === selectedRecipe.id)?.scheduledDate && (
                      <div className="mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded-md">
                        <p className="text-sm text-yellow-800">
                          📅 Planlagt til: {schedules.find(s => s.recipeId === selectedRecipe.id)?.scheduledDate?.toLocaleDateString('da-DK')} kl. {schedules.find(s => s.recipeId === selectedRecipe.id)?.scheduledTime || '09:00'}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-white rounded-lg shadow p-12 text-center">
                <div className="text-gray-400 mb-4">
                  <svg className="mx-auto h-12 w-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                </div>
                <h3 className="text-lg font-medium text-gray-900 mb-2">Vælg en opskrift</h3>
                <p className="text-gray-600">Klik på en opskrift i venstre side for at redigere tips og planlægge udgivelse.</p>
              </div>
            )}
          </div>
        </div>

        <div className="mt-12 bg-green-50 border border-green-200 rounded-lg p-6">
          <h2 className="text-lg font-medium text-green-900 mb-3">🎯 SEO Strategi</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-green-800">
            <div>
              <h3 className="font-medium mb-2">Udgivelsesfrekvens:</h3>
              <ul className="space-y-1">
                <li>• Maks 2 opskrifter om dagen</li>
                <li>• Jævne mellemrum mellem udgivelser</li>
                <li>• Undgå bulk-udgivelser</li>
                <li>• Weekend fri (mere naturlig)</li>
              </ul>
            </div>
            <div>
              <h3 className="font-medium mb-2">Content Kvalitet:</h3>
              <ul className="space-y-1">
                <li>• Personlige tips og erfaringer</li>
                <li>• Unikke billeder (lokalt lagret)</li>
                <li>• Manuel review af hver opskrift</li>
                <li>• Varierede opskrifter og titler der matcher søgning</li>
              </ul>
            </div>
          </div>
        </div>

        {/* Langtids oversigt */}
        <div className="mt-8 bg-blue-50 border border-blue-200 rounded-lg p-6">
          <h2 className="text-lg font-medium text-blue-900 mb-3">📊 Langtids Oversigt</h2>
          <div className="text-sm text-blue-800">
            <p><strong>Total opskrifter:</strong> {recipes.length}</p>
            <p><strong>Planlagt over:</strong> {Math.ceil(recipes.length / 2)} dage</p>
            <p><strong>Første udgivelse:</strong> {schedules.length > 0 ? schedules[0]?.scheduledDate?.toLocaleDateString('da-DK') : 'Ikke planlagt'}</p>
            <p><strong>Sidste udgivelse:</strong> {schedules.length > 0 ? schedules[schedules.length - 1]?.scheduledDate?.toLocaleDateString('da-DK') : 'Ikke planlagt'}</p>
            <p className="mt-2 text-xs">
              💡 Med 400 opskrifter og 2 om dagen (weekend fri) vil det tage ca. 200+ hverdage at udgive alle.
            </p>
          </div>
        </div>
      
      {/* Auto-Publisher komponent */}
      <AutoPublisher />

        {/* Edit Ingredients Modal */}
        {editingIngredients && selectedRecipe && (() => {
          const showSenseGroupPicks =
            selectedRecipe.dietaryCategories?.some((c) => String(c).toLowerCase() === 'sense') &&
            ingredientSenseGroups.length === editedIngredients.length
          return (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-lg shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto">
              <div className="p-6">
                <div className="flex justify-between items-center mb-6">
                  <h2 className="text-2xl font-bold text-gray-900">
                    Rediger Ingredienser - {selectedRecipe.title}
                  </h2>
                  <button
                    onClick={() => {
                      setEditingIngredients(false)
                      setEditedIngredients(selectedRecipe.ingredients || [])
                      setIngredientSenseGroups([])
                    }}
                    className="text-gray-400 hover:text-gray-600"
                  >
                    <X size={24} />
                  </button>
                </div>

                {showSenseGroupPicks && (
                  <p className="mb-4 text-sm text-gray-600 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
                    <strong>Sense-spisekasse:</strong> Vælg rubrik pr. linje (Håndfuld 1+2 = grønt, 3 = protein, 4 =
                    stivelse). Ved gem sættes både <code className="text-xs">ingredientGroups</code> og en flad liste i
                    kanonisk rækkefølge.
                  </p>
                )}

                <div className="space-y-3 mb-6">
                  {editedIngredients.map((ingredient, index) => (
                    <div key={index} className="space-y-2 p-3 border border-gray-200 rounded-lg">
                    <div className="grid grid-cols-12 gap-2 items-center">
                      <div className="col-span-3">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={(() => {
                            if (ingredient.amount === 0 || ingredient.amount === null || ingredient.amount === undefined) {
                              return ''
                            }
                            const str = String(ingredient.amount)
                            if (str.includes('.')) {
                              return str.replace('.', ',')
                            }
                            return str
                          })()}
                          onChange={(e) => {
                            let value = e.target.value
                            value = value.replace(/[^\d,.]/g, '')
                            const commaIndex = value.indexOf(',')
                            const dotIndex = value.indexOf('.')
                            if (commaIndex !== -1 && dotIndex !== -1) {
                              if (commaIndex < dotIndex) {
                                value = value.replace(/\./g, '')
                              } else {
                                value = value.replace(/,/g, '')
                              }
                            }
                            if (value === '' || value === ',') {
                              const updated = [...editedIngredients]
                              updated[index] = { ...ingredient, amount: 0 }
                              setEditedIngredients(updated)
                              return
                            }
                            const normalizedValue = value.replace(',', '.')
                            const numValue = parseFloat(normalizedValue)
                            if (!isNaN(numValue) && isFinite(numValue)) {
                              const updated = [...editedIngredients]
                              updated[index] = { ...ingredient, amount: numValue }
                              setEditedIngredients(updated)
                            }
                          }}
                          className="w-full px-2 py-1 border border-gray-300 rounded text-sm"
                          placeholder="Antal"
                        />
                      </div>
                      <div className="col-span-2">
                        <input
                          type="text"
                          value={ingredient.unit || ''}
                          onChange={(e) => {
                            const updated = [...editedIngredients]
                            updated[index] = { ...ingredient, unit: e.target.value }
                            setEditedIngredients(updated)
                          }}
                          className="w-full px-2 py-1 border border-gray-300 rounded text-sm"
                          placeholder="Enhed"
                        />
                      </div>
                      <div className="col-span-5">
                        <input
                          type="text"
                          value={ingredient.name || ''}
                          onChange={(e) => {
                            const updated = [...editedIngredients]
                            updated[index] = { ...ingredient, name: e.target.value }
                            setEditedIngredients(updated)
                          }}
                          className="w-full px-2 py-1 border border-gray-300 rounded text-sm"
                          placeholder="Ingrediens navn"
                        />
                      </div>
                      <div className="col-span-2">
                        <input
                          type="text"
                          value={ingredient.notes || ''}
                          onChange={(e) => {
                            const updated = [...editedIngredients]
                            updated[index] = { ...ingredient, notes: e.target.value }
                            setEditedIngredients(updated)
                          }}
                          className="w-full px-2 py-1 border border-gray-300 rounded text-sm"
                          placeholder="Note"
                        />
                      </div>
                      <div className="col-span-1">
                        <button
                          onClick={() => {
                            const updated = editedIngredients.filter((_, i) => i !== index)
                            setEditedIngredients(updated)
                            if (ingredientSenseGroups.length === editedIngredients.length) {
                              setIngredientSenseGroups(ingredientSenseGroups.filter((_, i) => i !== index))
                            }
                          }}
                          className="w-full p-1 text-red-600 hover:text-red-800"
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </div>
                    {showSenseGroupPicks && (
                      <div className="grid grid-cols-12 gap-2 items-center">
                        <label className="col-span-12 sm:col-span-3 text-xs font-medium text-gray-600 sm:pt-2">
                          Sense-gruppe
                        </label>
                        <div className="col-span-12 sm:col-span-9">
                          <select
                            value={ingredientSenseGroups[index] || 'Håndfuld 1+2'}
                            onChange={(e) => {
                              const next = [...ingredientSenseGroups]
                              next[index] = e.target.value
                              setIngredientSenseGroups(next)
                            }}
                            className="w-full max-w-md px-2 py-2 border border-gray-300 rounded text-sm bg-white"
                          >
                            {SENSE_SPISEKASSE_GROUP_TITLES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                    </div>
                  ))}
                </div>

                <div className="flex gap-3">
                  <button
                    onClick={() => {
                      setEditedIngredients([...editedIngredients, { name: '', amount: 0, unit: '', notes: '' }])
                      if (
                        selectedRecipe.dietaryCategories?.some((c) => String(c).toLowerCase() === 'sense')
                      ) {
                        setIngredientSenseGroups([...ingredientSenseGroups, 'Håndfuld 1+2'])
                      }
                    }}
                    className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700"
                  >
                    <Plus size={16} />
                    Tilføj ingrediens
                  </button>
                  <div className="flex-1" />
                  <button
                    onClick={() => {
                      setEditingIngredients(false)
                      setEditedIngredients(selectedRecipe.ingredients || [])
                      setIngredientSenseGroups([])
                    }}
                    className="px-4 py-2 bg-gray-300 text-gray-700 rounded-lg hover:bg-gray-400"
                  >
                    Annuller
                  </button>
                  <button
                    onClick={saveIngredients}
                    disabled={saving}
                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                  >
                    {saving ? 'Gemmer...' : 'Gem ingredienser'}
                  </button>
                </div>
              </div>
            </div>
          </div>
          )
        })()}

        {/* Edit Instructions Modal */}
        {editingInstructions && selectedRecipe && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-lg shadow-xl max-w-6xl w-full max-h-[90vh] overflow-y-auto">
              <div className="p-6">
                <div className="flex justify-between items-center mb-2">
                  <h2 className="text-2xl font-bold text-gray-900">
                    Rediger Fremgangsmåde - {selectedRecipe.title}
                  </h2>
                  <button
                    onClick={() => {
                      setEditingInstructions(false)
                      setEditedInstructions(selectedRecipe.instructions || [])
                    }}
                    className="text-gray-400 hover:text-gray-600"
                  >
                    <X size={24} />
                  </button>
                </div>
                <p className="text-sm text-gray-600 mb-4">
                  Skriv <code className="rounded bg-gray-100 px-1 py-0.5 text-xs">[[ing:valnødder]]</code> — ikke statiske gram.
                  Mængden kommer fra listen og skalerer med portioner (2 pers. → 25 g, 4 pers. → 50 g).
                  Klik på en ingrediens til højre for at indsætte tagget der, hvor markøren står.
                </p>

                <div className="grid grid-cols-1 lg:grid-cols-[1fr_260px] gap-4 mb-6">
                <div className="space-y-3">
                  {editedInstructions.map((instruction, index) => {
                    const recipeIngredients = collectRecipeIngredients(selectedRecipe)
                    const preview = expandIngredientTagsInInstruction(
                      linkIngredientTagsInText(String(instruction.instruction || ''), recipeIngredients),
                      recipeIngredients
                    )
                    return (
                    <div key={index} className="p-3 border border-gray-200 rounded-lg">
                      <div className="flex items-start gap-3">
                        <div className="flex-shrink-0 w-8 h-8 bg-gray-900 text-white rounded-full flex items-center justify-center text-sm font-bold">
                          {instruction.stepNumber || index + 1}
                        </div>
                        <div className="flex-1">
                          <textarea
                            ref={(el) => {
                              instructionTextareaRefs.current[index] = el
                            }}
                            rows={3}
                            value={instruction.instruction || ''}
                            onFocus={(e) => rememberInstructionCaret(index, e.currentTarget)}
                            onSelect={(e) => rememberInstructionCaret(index, e.currentTarget)}
                            onKeyUp={(e) => rememberInstructionCaret(index, e.currentTarget)}
                            onClick={(e) => rememberInstructionCaret(index, e.currentTarget)}
                            onChange={(e) => {
                              rememberInstructionCaret(index, e.currentTarget)
                              const updated = [...editedInstructions]
                              updated[index] = { ...instruction, instruction: e.target.value }
                              setEditedInstructions(updated)
                            }}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono text-sm"
                            placeholder="Tilsæt [[ing:valnødder]] og rør rundt…"
                          />
                          {preview ? (
                            <p className="mt-1.5 text-xs text-gray-500">
                              Ved {selectedRecipe.servings || 2} pers.: {preview}
                            </p>
                          ) : null}
                        </div>
                        <button
                          onClick={() => {
                            const updated = editedInstructions.filter((_, i) => i !== index)
                            updated.forEach((inst, i) => {
                              inst.stepNumber = i + 1
                            })
                            setEditedInstructions(updated)
                          }}
                          className="flex-shrink-0 p-1 text-red-600 hover:text-red-800"
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </div>
                    )
                  })}
                </div>
                <aside className="rounded-lg border border-gray-200 bg-gray-50 p-3 h-fit lg:sticky lg:top-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">
                    Indsæt ingrediens-tag
                  </p>
                  <div className="space-y-1">
                    {collectRecipeIngredients(selectedRecipe).map((ing, i, list) => {
                      const tag = ingredientNameTagForLine(list, i)
                      return (
                        <button
                          key={ing.rowId || ing.id || i}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => insertIngredientTagAtCaret(tag)}
                          className="w-full text-left rounded-md px-2 py-1.5 text-sm text-gray-800 hover:bg-white hover:ring-1 hover:ring-blue-200"
                        >
                          <span className="block">{formatPublishingIngredientLine(ing)}</span>
                          <span className="block font-mono text-[11px] text-blue-700">{tag}</span>
                        </button>
                      )
                    })}
                  </div>
                </aside>
                </div>

                <div className="flex gap-3">
                  <button
                    onClick={() => {
                      const newStep = {
                        stepNumber: editedInstructions.length + 1,
                        instruction: '',
                        time: 0,
                        tips: ''
                      }
                      setEditedInstructions([...editedInstructions, newStep])
                    }}
                    className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700"
                  >
                    <Plus size={16} />
                    Tilføj step
                  </button>
                  <div className="flex-1" />
                  <button
                    onClick={() => {
                      setEditingInstructions(false)
                      setEditedInstructions(selectedRecipe.instructions || [])
                    }}
                    className="px-4 py-2 bg-gray-300 text-gray-700 rounded-lg hover:bg-gray-400"
                  >
                    Annuller
                  </button>
                  <button
                    onClick={saveInstructions}
                    disabled={saving}
                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                  >
                    {saving ? 'Gemmer...' : 'Gem fremgangsmåde'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        {previewImage && (
          <AdminImagePreview
            src={previewImage.src}
            alt={previewImage.alt}
            onClose={() => setPreviewImage(null)}
          />
        )}
    </div>
  )
}
