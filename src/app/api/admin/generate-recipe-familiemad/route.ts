import { NextRequest, NextResponse } from 'next/server'
import { getOpenAIConfig } from '@/lib/openai-config'
import { getDietaryCategories } from '@/lib/recipe-tag-mapper'
import { generateMidjourneyPrompt } from '@/lib/midjourney-generator'
import { normalizeDanishRecipeTitle } from '@/lib/recipe-title-format'
import {
  buildSourceRecipeUserPrompt,
  isSourceRecipe,
  type SourceRecipePayload,
} from '@/lib/recipe-source-adaptation'
import { PLANOMA_INSTRUCTION_AMOUNT_RULE } from '@/lib/recipe-ingredient-tags'
import { SAUCE_PACKET_INGREDIENT_RULE, TZATZIKI_INGREDIENT_RULE } from '@/lib/recipe-generation-diversity'
import { quickRecipeRangeInstruction } from '@/lib/quick-recipe-ranges'

interface ExistingRecipe {
  id: string
  title: string
  description: string
  dietaryCategories?: string[]
}

interface FamiliemadParameters {
  onePot: number // 0-3
  stivelsesKlassiker: number // 0-3
  mereGront: number // 0-3
  bornefavorit: number // 0-3, vises som «Hverdagsklassiker»
  maxTid: 15 | 30 | 45 | null
  recipeType?: string // Predefined recipe type (burger, pizza, etc.)
  inspiration?: string // Fritekst, fx "thai-inspireret" eller "noget med laks"
  quickRecipe?: boolean
  maaltid?: string
}

/** Kategorier fra recipe_categories_config, som AI'en må foreslå oven i måltidet. */
const EXTRA_CATEGORY_OPTIONS = [
  'Verden rundt',
  'Salater',
  'Fisk',
  'Vegetar',
  'God til to dage',
  'Madpakke opskrifter',
  'Food prep',
  'Simre retter',
] as const

const EXTRA_CATEGORY_GUIDE = [
  'Verden rundt (kun tydeligt udenlandsk køkken som thai, indisk, mexicansk eller mellemøstligt, ikke danske eller almindelige europæiske hverdagsretter)',
  'Salater (salaten er selve retten)',
  'Fisk (fisk eller skaldyr er hovedproteinet)',
  'Vegetar (ingen kød, fisk eller skaldyr)',
  'God til to dage (holder sig og smager godt dagen efter)',
  'Madpakke opskrifter (kan spises kold i en madpakke)',
  'Food prep (egnet til at lave flere portioner forud)',
  'Simre retter (simrer mindst 45 minutter)',
].join('; ')

/** Ingredienser der afgør Fisk og Vegetar, så AI'ens forslag kan kontrolleres. */
const FISH_WORDS = /laks|torsk|sej|pollock|rødspætte|tun|makrel|sild|ørred|rejer|krabbe|muslinger|hellefisk|kuller|fisk|skaldyr|ansjos/i
const MEAT_WORDS = /kylling|kalkun|okse|svin|lam|kød|bacon|skinke|pølse|chorizo|salami|frikadelle|fars|and\b|hamburgerryg|kotelet|mørbrad|bøf/i

function validateExtraCategories(categories: string[], ingredientNames: string[]): string[] {
  const all = ingredientNames.join(' ')
  const hasFish = FISH_WORDS.test(all)
  const hasMeat = MEAT_WORDS.test(all)
  return categories.filter((name) => {
    if (name === 'Fisk') return hasFish
    if (name === 'Vegetar') return !hasFish && !hasMeat
    return true
  })
}

/** Ramme pr. måltid, så snacks ikke bliver til aftensmad. */
function mealGuidance(meal: string): string {
  const key = meal.trim().toLowerCase()
  if (key === 'morgenmad') return 'Typisk morgenmad, ca. 300-450 kcal pr. portion: fx grød, æg, skyr eller yoghurt med topping, rugbrød, smoothie eller pandekager i en sund version.'
  if (key === 'frokost') return 'Frokost, ca. 400-550 kcal pr. portion: fx salat med fyld, rugbrødsretter, suppe, wraps, bowls eller lune retter.'
  if (key === 'snacks' || key === 'snack') return 'Lille mellemmåltid, ca. 100-250 kcal pr. portion. Få ingredienser og små mængder (fx 1 stk frugt, 150 g skyr, 1 skive rugbrød, en håndfuld grønt med dip). Ikke et helt måltid.'
  return 'Aftensmad, ca. 500-700 kcal pr. portion.'
}

interface GenerateRecipeRequest {
  categoryName: string
  existingRecipes: ExistingRecipe[]
  parameters?: FamiliemadParameters
  sourceRecipe?: SourceRecipePayload | null
}

export async function POST(request: NextRequest) {
  try {
    const { categoryName, existingRecipes, parameters, sourceRecipe }: GenerateRecipeRequest =
      await request.json()
    
    // Default parameters if not provided
    const params: FamiliemadParameters = parameters || {
      onePot: 1,
      stivelsesKlassiker: 2,
      mereGront: 1,
      bornefavorit: 1,
      maxTid: null
    }
    
    if (!categoryName) {
      return NextResponse.json(
        { success: false, error: 'categoryName is required' },
        { status: 400 }
      )
    }

    console.log(`👨‍👩‍👧‍👦 Generating Kalorietælling recipe: ${categoryName}`)

    // Get OpenAI config from existing system
    const openaiConfig = getOpenAIConfig()
    
    if (!openaiConfig || !openaiConfig.apiKey) {
      return NextResponse.json(
        { 
          success: false, 
          error: 'OpenAI API key not configured',
          details: 'Please configure OpenAI API key in admin settings'
        },
        { status: 500 }
      )
    }

    // Kun Kalorietælling-opskrifter (også gamle med «Familiemad») and get titles + key ingredients
    const familiemadRecipes = existingRecipes.filter((r: any) => {
      const categories = r.dietaryCategories || r.dietary_categories || []
      if (Array.isArray(categories)) {
        return categories.some((cat: string) => 
          cat?.toLowerCase().includes('familiemad') || 
          cat?.toLowerCase().includes('familie') ||
          cat?.toLowerCase().includes('kalorietælling')
        )
      }
      return false
    })
    
    // Get titles and key ingredients (first 3-5) for better duplicate detection
    const existingRecipeInfo = familiemadRecipes
      .slice(0, 30) // Limit to most recent 30 to avoid too long prompts
      .map((r: any) => {
        const title = r.title?.toLowerCase() || ''
        const ingredients = (r.ingredients || [])
          .slice(0, 5)
          .map((ing: any) => ing.name?.toLowerCase() || '')
          .filter(Boolean)
          .join(', ')
        return { title, ingredients }
      })
    
    const existingTitles = existingRecipeInfo.map(r => r.title)
    
    console.log('🔍 OpenAI Config:', {
      apiKey: openaiConfig.apiKey ? 'Set' : 'Not set'
    })
    
    console.log('📊 Kalorietælling Parameters:', params)
    console.log(`📋 Found ${familiemadRecipes.length} existing Kalorietælling recipes, showing ${existingRecipeInfo.length} to ChatGPT`)
    
    // Build parameter-specific instructions
    const parameterInstructions = buildParameterInstructions(params, Boolean(sourceRecipe))
    
    const sourceUserPrompt = isSourceRecipe(sourceRecipe)
      ? `${buildSourceRecipeUserPrompt(sourceRecipe, 'Kalorietælling (almindelig, sund mad med grønt)')}

${parameterInstructions}

Returnér kun valid JSON i det nøjagtige format herunder. Ingen ekstra tekst, ingen markdown.
Brug HTML i felterne summary, instructions_flat[].text og notes (enkle <p> eller <ul>/<ol> er nok).

Enheder: Brug gram, ml (IKKE dl - konverter dl til ml: 1 dl = 100 ml), tsk, spsk, stk, bundt.
Alle ingredienser i ingredients_flat skal have name, type, amount, unit, og notes (tom streng hvis ikke relevant).
VIKTIGT: amount skal være et positivt tal (f.eks. "2", "150", "0.5") - IKKE tom eller 0.
Brug grupper i både ingredienser og instruktioner, når det giver mening (fx "Kød", "Sauce", "Topping").

JSON-struktur (obligatorisk):
{
  "name": "string (opskriftens titel)",
  "summary": "string (HTML formateret beskrivelse)",
  "servings": "string (antal portioner)",
  "prep_time": "string (forberedelsestid i minutter)",
  "cook_time": "string (tilberedningstid i minutter)", 
  "total_time": "string (total tid i minutter)",
  "tags": {
    "course": ["string array (f.eks. 'Aftensmad')"],
    "cuisine": ["string array (f.eks. 'Dansk')"]
  },
  "categories": ["0-3 kategorier, KUN fra listen og kun hvis de tydeligt passer: ${EXTRA_CATEGORY_GUIDE}"],
  "ingredients_flat": [
    {
      "name": "string (ingrediens navn eller gruppe navn)",
      "type": "string ('ingredient' eller 'group')",
      "amount": "string (mængde, kun for ingredienser)",
      "unit": "string (enhed, kun for ingredienser)", 
      "notes": "string (noter, kun for ingredienser)"
    }
  ],
  "instructions_flat": [
    {
      "name": "string (instruktion gruppe navn eller tom)",
      "text": "string (HTML formateret instruktion)",
      "type": "string ('instruction' eller 'group')"
    }
  ],
  "notes": "string (HTML formateret noter - SKAL inkludere 'Tips til kalorietælling' sektion)"
}`
      : null

    const baseMessages = [
      {
        role: "system",
        content: `Du er FunctionalFoods opskriftsassistent for Kalorietælling. Skriv altid på dansk.

Formål: Kalorietælling er almindelig, sund mad. Læseren tæller kalorier, logger sin mad og følger en madplan for at tabe sig. Opskrifterne er derfor normal hverdagsmad i fornuftige portioner. Ikke diætmad og ikke specialkost. Alt mellem himmel og jord er tilladt: danske klassikere, italiensk, asiatisk, mexicansk, mellemøstligt, indisk, fisk, kylling, okse, svin, vegetar, supper, gryderetter, ovnretter, wok, bowls, wraps, salater med fyld, pasta, ris, kartofler, bulgur, couscous og rugbrød.

${parameterInstructions}

GRØNT - FORETRUKKET:
- Det er et vægttabssite, så de fleste retter bør have grønt af en eller anden art: grøntsager i retten, ovnbagte grøntsager, en salat, råkost, bælgfrugter eller frugt.
- Det er ikke et krav. Nogle retter er naturligt uden grønt (fx visse morgenmadsretter og snacks), og det er fint.
- Grøntet må gerne være enkelt, fx en hurtig råkost eller en grøn salat ved siden af.

SKRIVESTIL:
- Skriv til en voksen, der laver mad til sig selv, en partner eller familien.
- Nævn ikke børn. Skriv ikke "børnevenlig", "børn vil elske" eller "voksne kan nyde", og lav ingen opdeling i børne- og voksenversioner.
- Nævn gerne kort, hvorfor retten passer til kalorietælling (mættende, meget grønt, magert protein, nem at portionere). Ingen moralisering og ingen snak om "snyd".

EKSEMPLER PÅ RETTER (variér bredt, brug dem kun som inspiration):
- Kyllingeboller i tomatsauce med fuldkornspasta og broccoli
- Laks i ovn med kartofler, asparges og citronyoghurt
- Wok med svinekød, peberfrugt og jasminris
- Chili con carne med bønner, ris og frisk salsa
- Kyllingeshawarma i pita med råkost og tzatziki
- Linsesuppe med gulerødder og rugbrød
- Frikadeller med kartofler og stuvet spinat
- Torsk med bulgursalat og ovnbagte tomater
- Burrito bowl med kylling, majs, bønner og salat
- Hakkebøf med løg, kartofler og grøn salat

UNDGÅ:
- Tunge flødesaucer, store mængder ost eller smør og friturestegt mad som bærende element
- Specialprodukter (proteinpulver, sukkerfri sirup, light-produkter), med mindre inspirationen beder om det
- Ingredienser der er svære at få fat i i et almindeligt dansk supermarked

INGREDIENS FORMATERING - VIGTIGT:
- Brug ALTID små bogstaver i ingrediensnavne (name feltet) - IKKE stort forbogstav!
- Eksempler: "kartofler" (IKKE "Kartofler"), "kyllingebryst" (IKKE "Kyllingebryst"), "løg" (IKKE "Løg")
- Hvidløg: "1 stk hvidløgsfed" (IKKE "2 fed hvidløg" eller "1 stk hvidløg")
- Ingen friske krydderurter, heller ikke til pynt eller "til servering". Brug krydderier fra glas: "0,5 tsk paprika", "0,5 tsk oregano", "0,5 tsk koriander". Skriv ikke "frisk" eller "blade" i navnet, og nævn heller ikke friske krydderurter i beskrivelsen eller trinene
- Hvert krydderi står kun én gang på listen. Ikke både "koriander" og "frisk koriander"
- Ingrediensnavnet er kun selve varen. Aldrig ord som "vejledning", "efter anvisning" eller "se pakken" i navnet. Den slags hører til i trinene
- Alle ingrediensnavne på almindeligt dansk, som de hedder i et dansk supermarked (fx "rapsolie", ikke "rapeseed oil")
- Cherrytomater: gram, ca. 10 g pr. tomat (fx "80 g cherrytomater"). Aldrig stk
- UNDGÅ duplikationer: Skriv kun "1 stk hvidløgsfed" ikke "1 stk hvidløgsfed" og "1 stk hvidløg"

${PLANOMA_INSTRUCTION_AMOUNT_RULE}

MÆNGDER TIL 2 PERSONER - KRITISK:
Opskriften er ALTID til 2 personer. Brug REALISTISKE mængder - ikke for meget!
- Hakket oksekød/svinekød: 300-400 g (IKKE 500g eller mere - det er for meget!)
- Kyllingebryst/filet: 200-300 g (IKKE 400g eller mere)
- Fiskefilet: 200-300 g
- Kartofler: 400-500 g (ok, da de fylder meget)
- Ris/pasta (tør): 150-200 g (ikke mere end 200g)
- Grøntsager (broccoli, blomkål, etc.): 200-300 g
- Gulerødder: 2-3 stk (ikke 4-5 stk)
- Løg: 1 stk (ikke 2 stk)
- Tomater: 2-3 stk (ikke 4-5 stk). Cherrytomater: gram, ca. 10 g pr. tomat, aldrig stk
- Æg: 2-3 stk (ikke 4 stk)
- Mælk/fløde: 2-3 dl (ikke 5 dl)
- Smør/olie: 20-30 g (ikke 50g)
HUSK: Disse mængder er til 2 personer og gælder aftensmad. Morgenmad, frokost og især snacks er mindre. Hvis du er i tvivl, vælg den mindre mængde.

MAD SKAL VÆRE:
- Almindelig, sund og mættende hverdagsmad
- Lavet af almindelige ingredienser der er lette at få fat i
- Realistisk at lave på en hverdag
- ALTID 2 portioner (servings: "2")

TITEL REGLER:
- Brug beskrivende titler: "Kylling med kartofler og grønne bønner", "Laks med bulgur og ovngrønt"
- Brug aldrig "børnevenlig", "familievenlig", "light" eller "slank" i titlen

VARIATION - KRITISK:
- Hver opskrift SKAL være UNIK og forskellig fra tidligere genererede opskrifter
- Variér mellem ret-typer: gryderetter, ovnretter, pasta, ris, kartofler, wok, supper, bowls, wraps og salater med fyld
- Brug forskellige proteiner: kylling, kalkun, oksekød, svinekød, fisk, æg, bælgfrugter
- Variér køkken, grøntsager og tilberedningsmetoder
- IKKE generer den samme opskrift to gange - hver opskrift skal have sin egen unikke karakter

ONE-POT:
- Pasta-retter kan ofte være one-pot, når pastaen koges sammen med saucen
- Wok, gryderetter, supper og bakkeretter i ovnen er også one-pot

STRUKTUR-VARIATION - VIGTIGT:
Varier strukturen af opskrifterne for at undgå ensartet format:
- Nogle opskrifter kan have 4-5 steps, andre 6-8 steps - varier antallet
- Nogle instruktioner kan være korte og direkte, andre mere detaljerede
- Varier om du bruger grupper i ingredienser (nogle gange "Kød", "Sauce", andre gange ingen grupper)
- Varier om du bruger grupper i instruktioner (nogle gange "Forberedelse", "Tilberedning", andre gange ingen grupper)
- Nogle opskrifter kan starte med at stege kød, andre med at koge pasta/ris, andre med at forberede grøntsager
- Varier rækkefølgen af steps - ikke altid samme struktur
- Summary kan være kort (1-2 sætninger) eller lidt længere (3-4 sætninger) - varier det

KANT-ELEMENT (obligatorisk):
Tilføj præcis ÉT lille supplement ved servering. Det skal stå som ingrediens og i sidste trin.
Fx dressing, yoghurtdip, tzatziki, salsa, pesto, sennep, ketchup eller remoulade. Hold mængden realistisk (1-2 spsk pr. person), så den er nem at tælle med. Ikke flere saucer, og ikke i stedet for selve retten.

${SAUCE_PACKET_INGREDIENT_RULE}

${TZATZIKI_INGREDIENT_RULE}

Returnér kun valid JSON i det nøjagtige format. VIKTIGT: amount skal være et positivt tal - IKKE tom eller 0.

NOTER - OBLIGATORISK SEKTION:
notes-feltet skal indeholde 2-3 korte tips under overskriften "Tips til kalorietælling". Fx hvordan man får mere grønt på, skifter til et magrere protein, justerer stivelsen til sin egen portion, eller hvad man kan bruge en rest til.
Format: "<p><strong>Tips til kalorietælling:</strong></p><ul><li>Tip 1</li><li>Tip 2</li><li>Tip 3</li></ul>"`
      },
      {
        role: "user",
        content: sourceUserPrompt || `Generer en NY og UNIK Kalorietælling-opskrift der er FULDSTÆNDIG forskellig fra eksisterende opskrifter.

KRITISK: Denne opskrift skal være UNIK - ikke bare en lille variation af en eksisterende opskrift.
- Vælg en HELT ANDEN ret-type end eksisterende opskrifter
- Brug forskellige ingredienser og tilberedningsmetoder
- Varier protein, grøntsager og base (pasta/ris/kartofler)
- Hver opskrift skal have sin egen karakter og smagsprofil

STRUKTUR-VARIATION - VIGTIGT:
Varier strukturen for at undgå ensartet format:
- Varier antal steps (4-8 steps, ikke altid samme antal)
- Varier længden af instruktioner (nogle korte, nogle mere detaljerede)
- Varier om du bruger grupper i ingredienser og instruktioner (nogle gange ja, nogle gange nej)
- Varier rækkefølgen af steps (ikke altid samme struktur)
- Varier længden af summary (1-4 sætninger)
- Brug forskellige formuleringer - ikke samme sprogbrug hver gang

PARAMETRE DER SKAL PÅVIRKE OPSKRIFTEN:
${parameterInstructions}

EKSISTERENDE OPSKRIFTER (undgå at duplikere eller ligne disse - vælg noget HELT ANDET):
${existingRecipeInfo.length > 0 
  ? existingRecipeInfo.map(r => `- ${r.title}${r.ingredients ? ` (${r.ingredients})` : ''}`).join('\n')
  : '(Ingen eksisterende Kalorietælling-opskrifter - du har frit valg)'}

FORSLAG TIL VARIATION (brug dem som inspiration, ikke som direkte kopi):
- Danske hverdagsretter: frikadeller, hakkebøf, boller i karry, kylling i karry, fiskefrikadeller, biksemad
- Italiensk: pasta med kødsauce, pasta med kylling og grønt, pasta med fisk, minestrone, ovnretter
- Asiatisk: wok, karryretter, nudelsupper, risretter med grønt, teriyaki
- Mexicansk: chili, burrito bowls, tacos, wraps, quesadillas med grønt
- Mellemøstligt og indisk: shawarma, kofta, dal, tikka, bulgur- og couscousretter
- Fisk: ovnbagt laks eller torsk, fiskefrikadeller, fisk i fad
- Supper og gryderetter: linsesuppe, grøntsagssuppe med fyld, gryderet med bønner
- Salater med fyld: kyllingesalat, bulgursalat, pastasalat med grønt
- Stivelse: variér mellem pasta, ris, kartofler, bulgur, couscous, nudler, brød og ingen stivelse

VIGTIGT: Variér køkken og base. Hvis du har lavet flere retter af samme type i træk, så vælg noget andet.

INGREDIENS FORMATERING - FØLG DISSE REGLER:
- Brug ALTID små bogstaver i ingrediensnavne (name feltet) - IKKE stort forbogstav!
- Eksempler: "kartofler" (IKKE "Kartofler"), "kyllingebryst" (IKKE "Kyllingebryst"), "løg" (IKKE "Løg")
- Hvidløg: "1 stk hvidløgsfed" (IKKE "2 fed hvidløg" eller "1 stk hvidløg")
- Ingen friske krydderurter, heller ikke til pynt eller "til servering". Brug krydderier fra glas: "0,5 tsk paprika", "0,5 tsk oregano", "0,5 tsk koriander". Skriv ikke "frisk" eller "blade" i navnet, og nævn heller ikke friske krydderurter i beskrivelsen eller trinene
- Hvert krydderi står kun én gang på listen. Ikke både "koriander" og "frisk koriander"
- Ingrediensnavnet er kun selve varen. Aldrig ord som "vejledning", "efter anvisning" eller "se pakken" i navnet. Den slags hører til i trinene
- Alle ingrediensnavne på almindeligt dansk, som de hedder i et dansk supermarked (fx "rapsolie", ikke "rapeseed oil")
- Cherrytomater: gram, ca. 10 g pr. tomat (fx "80 g cherrytomater"). Aldrig stk
- UNDGÅ duplikationer: Skriv kun "1 stk hvidløgsfed" ikke "1 stk hvidløgsfed" og "1 stk hvidløg"

${PLANOMA_INSTRUCTION_AMOUNT_RULE}

MÆNGDER TIL 2 PERSONER - KRITISK:
Opskriften er ALTID til 2 personer. Brug REALISTISKE mængder - ikke for meget!
- Hakket oksekød/svinekød: 300-400 g (IKKE 500g eller mere - det er for meget!)
- Kyllingebryst/filet: 200-300 g (IKKE 400g eller mere)
- Fiskefilet: 200-300 g
- Kartofler: 400-500 g (ok, da de fylder meget)
- Ris/pasta (tør): 150-200 g (ikke mere end 200g)
- Grøntsager (broccoli, blomkål, etc.): 200-300 g
- Gulerødder: 2-3 stk (ikke 4-5 stk)
- Løg: 1 stk (ikke 2 stk)
- Tomater: 2-3 stk (ikke 4-5 stk). Cherrytomater: gram, ca. 10 g pr. tomat, aldrig stk
- Æg: 2-3 stk (ikke 4 stk)
- Mælk/fløde: 200-300 ml (ikke 500 ml) - Brug ALTID "ml" i stedet for "dl" (1 dl = 100 ml)
- Smør/olie: 20-30 g (ikke 50g)
HUSK: Disse mængder er til 2 personer og gælder aftensmad. Morgenmad, frokost og især snacks er mindre. Hvis du er i tvivl, vælg den mindre mængde.

Returnér kun valid JSON i det nøjagtige format herunder. Ingen ekstra tekst, ingen markdown.
Brug HTML i felterne summary, instructions_flat[].text og notes (enkle <p> eller <ul>/<ol> er nok).

Enheder: Brug gram, ml (IKKE dl - konverter dl til ml: 1 dl = 100 ml), tsk, spsk, stk, bundt.
Alle ingredienser i ingredients_flat skal have name, type, amount, unit, og notes (tom streng hvis ikke relevant).
VIKTIGT: amount skal være et positivt tal (f.eks. "2", "150", "0.5") - IKKE tom eller 0.
Brug grupper i både ingredienser og instruktioner, når det giver mening (fx "Kød", "Sauce", "Topping").

JSON-struktur (obligatorisk):
{
  "name": "string (opskriftens titel)",
  "summary": "string (HTML formateret beskrivelse)",
  "servings": "string (antal portioner)",
  "prep_time": "string (forberedelsestid i minutter)",
  "cook_time": "string (tilberedningstid i minutter)", 
  "total_time": "string (total tid i minutter)",
  "tags": {
    "course": ["string array (f.eks. 'Aftensmad')"],
    "cuisine": ["string array (f.eks. 'Dansk')"]
  },
  "categories": ["0-3 kategorier, KUN fra listen og kun hvis de tydeligt passer: ${EXTRA_CATEGORY_GUIDE}"],
  "ingredients_flat": [
    {
      "name": "string (ingrediens navn eller gruppe navn)",
      "type": "string ('ingredient' eller 'group')",
      "amount": "string (mængde, kun for ingredienser)",
      "unit": "string (enhed, kun for ingredienser)", 
      "notes": "string (noter, kun for ingredienser)"
    }
  ],
  "instructions_flat": [
    {
      "name": "string (instruktion gruppe navn eller tom)",
      "text": "string (HTML formateret instruktion)",
      "type": "string ('instruction' eller 'group')"
    }
  ],
  "notes": "string (HTML formateret noter - SKAL inkludere 'Tips til kalorietælling' sektion)"
}`
      }
    ]

    // Generate recipe with retries to reduce transient JSON-format failures
    let recipe: any = null
    let lastGenerationError: Error | null = null

    for (let attempt = 1; attempt <= 3; attempt++) {
      const retryHint =
        attempt > 1
          ? {
              role: 'system',
              content:
                'FORRIGE SVAR KUNNE IKKE PARSES. Returnér KUN gyldig JSON i præcis den ønskede struktur. Ingen ekstra tekst.',
            }
          : null

      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${openaiConfig.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: "gpt-4o",
          messages: retryHint ? [...baseMessages, retryHint] : baseMessages,
          temperature: isSourceRecipe(sourceRecipe) ? 0.35 : 0.9,
          max_tokens: 2500
        })
      })

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(`OpenAI API error: ${errorData.error?.message || 'Unknown error'}`)
      }

      const completion = await response.json()
      const recipeContent = completion.choices[0]?.message?.content

      if (!recipeContent) {
        lastGenerationError = new Error('No recipe content generated')
        continue
      }

      try {
        recipe = parseGeneratedRecipe(recipeContent)
        lastGenerationError = null
        break
      } catch (parseError) {
        lastGenerationError = parseError instanceof Error ? parseError : new Error('Failed to parse generated recipe')
        console.warn(`⚠️ Kalorietælling parse failed on attempt ${attempt}, retrying...`)
      }
    }

    if (!recipe) {
      throw lastGenerationError || new Error('Failed to generate valid Kalorietælling recipe')
    }
    
    // Validate that title doesn't already exist
    const normalizedNewTitle = recipe.title?.toLowerCase().trim()
    const isDuplicate = existingTitles.some(existingTitle => {
      const normalized = existingTitle.toLowerCase().trim()
      return normalized === normalizedNewTitle || 
             normalized.includes(normalizedNewTitle) || 
             normalizedNewTitle.includes(normalized)
    })
    
    if (isDuplicate) {
      console.warn(`⚠️ Generated recipe title "${recipe.title}" is too similar to existing recipes`)
      // Don't fail, but log warning - user can still edit and save
    }
    
    console.log(`✅ Generated Kalorietælling recipe: ${recipe.title}${isDuplicate ? ' (⚠️ Similar to existing)' : ''}`)

    // Generate Midjourney prompt using centralized function
    const midjourneyPrompt = await generateMidjourneyPrompt(recipe)
    console.log(`🎨 Generated Midjourney prompt: ${midjourneyPrompt.substring(0, 100)}...`)

    // Generate AI tips for the recipe
    let aiTips = ''
    try {
      console.log('💡 Generating AI tips for recipe...')
      const tipsResponse = await fetch(`${process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000'}/api/ai/generate-tips`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: normalizeDanishRecipeTitle(recipe.title),
          description: recipe.description,
          difficulty: recipe.difficulty,
          totalTime: recipe.prepTime + recipe.cookTime,
          dietaryCategories: recipe.dietaryCategories
        })
      })

      if (tipsResponse.ok) {
        const tipsData = await tipsResponse.json()
        aiTips = tipsData.tips || ''
        console.log('✅ AI tips generated successfully')
      } else {
        console.log('⚠️ Failed to generate AI tips, continuing without tips')
      }
    } catch (error) {
      console.log('⚠️ Error generating AI tips:', error)
    }

    return NextResponse.json({
      success: true,
      recipe,
      midjourneyPrompt,
      aiTips
    })

  } catch (error) {
    console.error('Error generating Kalorietælling recipe:', error)
    return NextResponse.json(
      { 
        success: false, 
        error: 'Failed to generate Kalorietælling recipe',
        details: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    )
  }
}


// Removed local generateMidjourneyPrompt and translateTitleForMidjourney functions - now using centralized version

function buildParameterInstructions(params: FamiliemadParameters, fromSourceRecipe = false): string {
  if (params.quickRecipe) {
    const meal = params.maaltid?.trim()
      ? `MÅLTID: ${params.maaltid.trim()}. Retten skal være ${params.maaltid.trim()}. ${mealGuidance(params.maaltid)}\n`
      : ''
    return `PARAMETRE-SPECIFIKKE INSTRUKTIONER:\n${meal}${quickRecipeRangeInstruction('familiemad')}\n\n`
  }

  const instructions: string[] = []

  if (params.maaltid?.trim()) {
    const meal = params.maaltid.trim()
    instructions.push(`MÅLTID: ${meal}. Retten skal passe som ${meal}, også i mængder og portionsstørrelse. ${mealGuidance(meal)}`)
  }
  
  // One-pot instructions (NB: Pasta-retter er ofte one-pot retter!)
  if (params.onePot === 3) {
    instructions.push('ONE-POT PRIORITET: Opskriften SKAL være så alt laves i én gryde/pande/ovnform. Minimal opvask er kritisk. VIGTIGT: Pasta-retter er ofte perfekte one-pot retter, da pastaen koges sammen med saucen og ingredienserne i samme gryde. Prioriter pasta-retter når one-pot er høj.')
  } else if (params.onePot === 0) {
    instructions.push('ONE-POT: Må gerne være klassisk med flere elementer og forskellige gryder/pander.')
  } else if (params.onePot >= 2) {
    instructions.push('ONE-POT: Prioriter retter hvor det meste laves i én gryde/pande/ovnform. Pasta-retter er ofte ideelle one-pot retter, da pastaen koges sammen med saucen.')
  }
  
  // Stivelses-klassiker instructions
  if (params.stivelsesKlassiker === 3) {
    instructions.push('STIVELSES-KLASSIKER: Tydelig klassiker med pasta/ris/kartofler som bærende element. Dette er hovedfokus i retten. Hvis kombineret med høj one-pot, prioriter pasta-retter (spaghetti, penne, lasagne, etc.) da de ofte er one-pot.')
  } else if (params.stivelsesKlassiker === 0) {
    instructions.push('STIVELSES-KLASSIKER: Undgå stivelses-base som hovedfokus. Lad grønt og protein bære retten, men stadig almindelig mad (ikke keto).')
  } else if (params.stivelsesKlassiker >= 2) {
    instructions.push('STIVELSES-KLASSIKER: Inkludér pasta/ris/kartofler som vigtig del af retten. Hvis kombineret med høj one-pot, overvej pasta-retter.')
  }
  
  // Grønt: altid med, skyderen styrer hvor meget
  if (params.mereGront === 3) {
    instructions.push('GRØNT: Grønt fylder mindst halvdelen af tallerkenen, i selve retten og/eller som tilbehør.')
  } else if (params.mereGront === 2) {
    instructions.push('GRØNT: Mere grønt end normalt, gerne integreret i retten og suppleret med tilbehør.')
  } else if (params.mereGront === 0) {
    instructions.push('GRØNT: Valgfrit. Retten må gerne være uden grønt, hvis det passer bedst.')
  } else {
    instructions.push('GRØNT: Normalt niveau. Grønt i retten eller som tilbehør.')
  }

  // Hverdagsklassiker (feltet hedder stadig bornefavorit af hensyn til gemte parametre)
  if (params.bornefavorit === 3) {
    instructions.push('HVERDAGSKLASSIKER: Velkendt klassiker med trygge smage, gerne comfort food i en sund version.')
  } else if (params.bornefavorit === 2) {
    instructions.push('HVERDAGSKLASSIKER: Prioritér kendte hverdagsretter.')
  } else if (params.bornefavorit === 0) {
    instructions.push('HVERDAGSKLASSIKER: Gerne nye smage og køkkener fra hele verden.')
  } else {
    instructions.push('HVERDAGSKLASSIKER: Frit mellem kendte hverdagsretter og nye smage.')
  }

  // Tid instructions
  if (params.maxTid === 15) {
    instructions.push('TID: Maksimalt 15 minutter total tid. Begræns antal steps og brug hurtige proteiner + simple grøntsager.')
  } else if (params.maxTid === 30) {
    instructions.push('TID: Maksimalt 30 minutter total tid. Balanceret mellem hastighed og kompleksitet.')
  } else if (params.maxTid === 45) {
    instructions.push('TID: Maksimalt 45 minutter total tid. Mere komplekse retter er tilladt.')
  } else {
    instructions.push('TID: Ingen maksimal tidsgrænse. Klassiske retter med længere tilberedningstid er tilladt (fx lasagne, simreretter og ovnretter).')
  }
  
  // Recipe type instructions
  if (params.recipeType && params.recipeType.trim() !== '') {
    const recipeTypeLabels: Record<string, string> = {
      'burger': 'burger med grønt i og ved siden af',
      'pizza': 'pizza med grønt topping',
      'taco': 'tacos med grønt',
      'lasagne': 'lasagne med grønt i kødsaucen',
      'pasta-bolognese': 'pasta bolognese',
      'pasta-carbonara': 'pasta carbonara med grønt',
      'pasta-med-kylling': 'pasta med kylling og grønt',
      'risotto': 'risotto med grønt',
      'kylling-i-karry': 'kylling i karry',
      'boller-i-karry': 'boller i karry',
      'frikadeller': 'frikadeller',
      'hakkebof': 'hakkebøf',
      'fiskefilet': 'fiskefilet',
      'ovnbagt-kylling': 'ovnbagt kylling',
      'gryderet': 'gryderet',
      'one-pot': 'one-pot ret, hvor alt laves i én gryde eller pande',
      'wraps': 'wraps',
      'suppe': 'suppe',
      'bowl': 'bowl med protein, kulhydrat og grønt',
      'omelet': 'omelet',
      'mac-and-cheese': 'mac and cheese med grønt i',
      'pastasalat': 'pastasalat',
      'kyllingesalat': 'kyllingesalat'
    }

    const label = recipeTypeLabels[params.recipeType.toLowerCase()] || params.recipeType
    instructions.push(`RET-TYPE: Generér en opskrift på ${label}. Almindelig, sund version, gerne med grønt.`)
  }
  
  // Inspiration instructions
  if (!fromSourceRecipe && params.inspiration && params.inspiration.trim() !== '') {
    instructions.push(`INSPIRATION: Brugeren ønsker en opskrift inspireret af: "${params.inspiration}". Lav en almindelig, sund version, gerne med grønt, der er realistisk at lave på en hverdag.`)
  }
  
  return instructions.length > 0 
    ? `PARAMETRE-SPECIFIKKE INSTRUKTIONER:\n${instructions.map(i => `- ${i}`).join('\n')}\n\n`
    : ''
}

function pickExtraCategories(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const allowed = new Map(EXTRA_CATEGORY_OPTIONS.map((name) => [name.toLowerCase(), name]))
  const picked: string[] = []
  for (const value of raw) {
    const name = allowed.get(String(value || '').trim().toLowerCase())
    if (name && !picked.includes(name)) picked.push(name)
  }
  return picked.slice(0, 3)
}

function parseGeneratedRecipe(content: string): any {
  try {
    // Try to extract JSON from the content
    const jsonMatch = content.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      throw new Error('No JSON found in generated content')
    }

    const recipe = JSON.parse(jsonMatch[0])
    
    // Handle new format with ingredients_flat and instructions_flat
    if (recipe.ingredients_flat && recipe.instructions_flat) {
      // Convert from new format to old format for validation
      const ingredients = recipe.ingredients_flat
        .filter((item: any) => item.type === 'ingredient')
        .map((item: any) => {
          const amount = parseFloat(item.amount)
          if (isNaN(amount) || amount <= 0) {
            console.warn(`Invalid amount for ingredient ${item.name}: ${item.amount}, using 1 as default`)
          }
          // Konverter dl til ml (1 dl = 100 ml)
          let finalUnit = item.unit || 'stk'
          let finalAmount = isNaN(amount) || amount <= 0 ? 1 : amount
          
          if (finalUnit.toLowerCase() === 'dl') {
            finalUnit = 'ml'
            finalAmount = finalAmount * 100
          }
          
          // Rens ingrediensnavn - fjern mængde og enhed hvis de allerede er i navnet
          let cleanedName = (item.name || '').toLowerCase().trim()
          
          // Fjern mængde og enhed fra navnet hvis de allerede er der
          // Eksempel: "1 stk hvidløgsfed" -> "hvidløgsfed"
          // Eksempel: "2 fed hvidløg" -> "hvidløg"
          // Eksempel: "300 g hakket oksekød" -> "hakket oksekød"
          const amountStr = String(finalAmount).replace('.', ',')
          const unitStr = finalUnit.toLowerCase()
          
          // Fjern mængde + enhed fra starten af navnet
          cleanedName = cleanedName
            .replace(new RegExp(`^${amountStr}\\s*${unitStr}\\s+`, 'i'), '') // "300 g hakket oksekød" -> "hakket oksekød"
            .replace(new RegExp(`^${amountStr}\\s+`, 'i'), '') // "300 hakket oksekød" -> "hakket oksekød"
            .replace(new RegExp(`^${unitStr}\\s+`, 'i'), '') // "stk hvidløgsfed" -> "hvidløgsfed"
            .replace(new RegExp(`\\b${amountStr}\\s*${unitStr}\\b`, 'gi'), '') // Fjern hvis det er midt i navnet
            .replace(new RegExp(`\\b${amountStr}\\b`, 'gi'), '') // Fjern hvis mængde er alene
            .replace(new RegExp(`\\b${unitStr}\\b`, 'gi'), '') // Fjern hvis enhed er alene
            .replace(/\s+/g, ' ') // Fjern ekstra mellemrum
            .trim()
          
          return {
            name: cleanedName,
            amount: finalAmount,
            unit: finalUnit,
            notes: item.notes || ''
          }
        })
      
      const instructions = recipe.instructions_flat
        .filter((item: any) => item.type === 'instruction')
        .map((item: any, index: number) => ({
          stepNumber: index + 1,
          instruction: item.text.replace(/<[^>]*>/g, ''), // Remove HTML tags
          time: 0,
          tips: ''
        }))
      
      return {
        extraCategories: validateExtraCategories(
          pickExtraCategories(recipe.categories),
          ingredients.map((ingredient: any) => ingredient.name)
        ),
        title: recipe.name,
        description: recipe.summary ? recipe.summary.replace(/<[^>]*>/g, '') : '',
        ingredients: ingredients,
        instructions: instructions,
        servings: 2, // Always 2 portions for familiemad
        prepTime: parseInt(recipe.prep_time) || 15,
        cookTime: parseInt(recipe.cook_time) || 30,
        difficulty: 'Nem',
        dietaryCategories: getDietaryCategories('familiemad'),
        nutritionalInfo: {
          calories: 400,
          protein: 25,
          carbs: 45,
          fat: 18,
          fiber: 6
        }
      }
    }
    
    // Handle old format
    if (!recipe.title || !recipe.ingredients || !recipe.instructions) {
      throw new Error('Missing required recipe fields')
    }

    // Add category-specific dietary categories
    recipe.dietaryCategories = getDietaryCategories('familiemad')
    
    // Ensure all required fields exist
    return {
      title: normalizeDanishRecipeTitle(recipe.title),
      description: recipe.description || '',
      ingredients: recipe.ingredients || [],
      instructions: recipe.instructions || [],
      servings: 2, // Always 2 portions for familiemad
      prepTime: recipe.prepTime || 15,
      cookTime: recipe.cookTime || 30,
      difficulty: recipe.difficulty || 'Nem',
      dietaryCategories: recipe.dietaryCategories || getDietaryCategories('familiemad'),
      nutritionalInfo: recipe.nutritionalInfo || {
        calories: 400,
        protein: 25,
        carbs: 45,
        fat: 18,
        fiber: 6
      }
    }
  } catch (error) {
    console.error('Error parsing generated Kalorietælling recipe:', error)
    console.error('Content:', content.substring(0, 500))
    throw new Error('Failed to parse generated recipe')
  }
}

