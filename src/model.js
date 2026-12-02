import { productById, recipeMigrations } from './data.js';
import {
  generatorProfile,
  generatorDefaults,
  generatorWater,
  generatorTitle,
  generatorDish,
  generatorIssues,
  generatedSteps,
} from './generator-engine.js';
import { absorptionWater, guidedGrainSteps } from './cooking-guide.js';

export function migrateRecipeEntry(entry) {
  const migration = recipeMigrations[entry.recipeId];
  if (!migration) return entry;
  // A substitution keyed by a former ingredient moves to the ingredient that took its place.
  const renamed = Object.entries(entry.choices || {}).map(([key, value]) => [
    migration.choiceMap?.[key] || key,
    value,
  ]);
  const choices = { ...(migration.choices || {}), ...Object.fromEntries(renamed) };
  if (entry.recipeId === 'pasta-milk' && entry.choices?.milkPowder)
    choices.cream = entry.choices.milkPowder;
  // A module that was split in the generator maps to several modules there.
  const modules = (Array.isArray(entry.modules) ? entry.modules : []).flatMap(
    (id) => migration.moduleMap?.[id] || [id],
  );
  return {
    ...entry,
    recipeId: migration.recipeId,
    choices,
    modules: [...new Set([...migration.modules, ...modules])],
  };
}
export function recipeHasMeal(recipe, meal) {
  return meal === 'all' || recipe.mealTags.includes(meal);
}
export function recipeHasBase(recipe, base) {
  if (base === 'all' || recipe.base === base) return true;
  const ids = recipeProductIds(recipe);
  return base === 'legumes'
    ? ['lentils', 'beans', 'chickpeas'].some((id) => ids.includes(id))
    : ids.includes(base);
}
export function filterRecipes(
  items,
  { meal = 'all', base = 'all', kind = 'all', mode = 'sea' } = {},
) {
  return items.filter(
    (recipe) =>
      (mode === 'shore' || !recipe.shore) &&
      recipeHasMeal(recipe, meal) &&
      recipeHasBase(recipe, base) &&
      (kind === 'all' || recipe.kind === kind || recipe.kinds?.includes(kind)),
  );
}

export function selectedRecipeModules(recipe, ids = []) {
  const selected = [];
  for (const id of ids) {
    const module = recipe.modules?.find((m) => m.id === id);
    if (!module) continue;
    if (module.group && !module.multiple) {
      const index = selected.findIndex((m) => m.group === module.group);
      if (index >= 0) selected.splice(index, 1);
    }
    if (!selected.some((m) => m.id === id)) selected.push(module);
  }
  if (recipe.generator) selected.unshift(...generatorDefaults(recipe, selected));
  return selected;
}
export function recipeTitle(recipe, choices = {}, moduleIds = []) {
  const modules = selectedRecipeModules(recipe, moduleIds);
  if (recipe.generator) return generatorTitle(recipe, choices, modules);
  return modules.find((m) => m.title)?.title || recipe.resultTitle || recipe.title;
}
// Problems with the current generator selection, each with the option and a reason.
export function selectionIssues(recipe, choices = {}, moduleIds = []) {
  if (!recipe.generator) return [];
  return generatorIssues(
    generatorProfile(recipe, choices),
    selectedRecipeModules(recipe, moduleIds),
  );
}
// Keeps a generator selection valid: drops modules that break a rule and adds the first
// option a base requires. Used for saved favourites, links and the map.
export function normalizeSelection(recipe, choices = {}, moduleIds = []) {
  if (!recipe.generator) return moduleIds;
  let ids = moduleIds.filter((id) => recipe.modules.some((m) => m.id === id));
  for (let guard = 0; guard < 10; guard++) {
    const profile = generatorProfile(recipe, choices);
    const issue = generatorIssues(profile, selectedRecipeModules(recipe, ids))[0];
    if (!issue) break;
    if (issue.id === profile.id) ids = [...ids, profile.requires[0]];
    else ids = ids.filter((id) => id !== issue.id);
  }
  return ids;
}
// The reason an option cannot join the current generator selection, if any.
export function optionBlocked(recipe, choices = {}, moduleIds = [], optionId) {
  if (!recipe.generator || moduleIds.includes(optionId)) return null;
  const option = recipe.modules.find((m) => m.id === optionId);
  const kept = moduleIds.filter(
    (id) =>
      !option?.group ||
      option.multiple ||
      recipe.modules.find((m) => m.id === id)?.group !== option.group,
  );
  const issue = selectionIssues(recipe, choices, [...kept, optionId]).find(
    (i) => !selectionIssues(recipe, choices, kept).some((before) => before.id === i.id),
  );
  return issue?.reason || null;
}
// The recipe's own ingredients and those every generator base brings, whichever is chosen.
export function coreIngredients(recipe) {
  return [
    ...recipe.ingredients,
    ...(recipe.generator?.bases || []).flatMap((base) => base.ingredients || []),
  ];
}
export function effectiveIngredients(recipe, moduleIds = [], choices = null) {
  // A generator base may bring its own ingredients (a batter), and a module may use other
  // amounts with some bases (more milk powder for thin pancakes).
  const profile = recipe.generator ? generatorProfile(recipe, choices || {}) : null;
  const items = [
    ...recipe.ingredients,
    ...(profile?.ingredients || []),
    ...selectedRecipeModules(recipe, moduleIds).flatMap((m) =>
      (m.ingredientsByBase?.[profile?.id] || m.ingredients).map((i) => ({ ...i, moduleId: m.id })),
    ),
  ];
  // A generator technique can rule out a substitute: crispbread does not soak up egg.
  const excluded = choices && profile?.noSubstitutes;
  return excluded
    ? items.map((i) => ({
        ...i,
        alternatives: i.alternatives.filter((a) => !excluded.includes(a.id)),
      }))
    : items;
}

export function resolveIngredient(ingredient, chosenId) {
  return ingredient.alternatives.find((a) => a.id === chosenId) || ingredient;
}
export function availableRecipe(recipe, pantry, moduleIds = [], choices = {}) {
  const inventory = new Set(pantry);
  return effectiveIngredients(recipe, moduleIds, choices).every(
    (i) => inventory.has(i.id) || i.alternatives.some((a) => inventory.has(a.id)),
  );
}
export function missingIngredients(recipe, pantry) {
  const inventory = new Set(pantry);
  return recipe.ingredients.filter(
    (i) => !inventory.has(i.id) && !i.alternatives.some((a) => inventory.has(a.id)),
  );
}

function generatedFact(recipe, generated, modules, key) {
  if (!generated) return recipe[key];
  const dish = generatorDish(recipe, generated.profile, modules);
  return dish?.[key] || generated.profile[key] || recipe[key];
}
export function prepareRecipe(
  recipe,
  choices = {},
  packSizes = {},
  anchorId = null,
  moduleIds = [],
  { crew = 1 } = {},
) {
  const modules = selectedRecipeModules(recipe, moduleIds);
  const resolved = effectiveIngredients(recipe, moduleIds, choices).map((i) => ({
    ...resolveIngredient(i, choices[i.id]),
    originalId: i.id,
    moduleId: i.moduleId,
  }));
  const packaged = resolved.filter((i) => productById[i.id].packages);
  // A generator base may choose its own default pack (the tomato soup takes 500 g passata).
  const defaultPacks = {
    ...recipe.defaultPacks,
    ...(recipe.generator && generatorProfile(recipe, choices).defaultPacks),
  };
  // Whole packs for the crew. One cook gets the chosen or default pack. A larger crew gets
  // as many of the chosen packs, or the pack size and number, that come closest to one
  // default pack per person: a second can, or one larger can.
  const selectedPack = (i) => {
    const packs = productById[i.id].packages;
    const single =
      packs.find((p) => p.size === Number(packSizes[i.id] ?? defaultPacks[i.id])) || packs[0];
    if (crew === 1) return { ...single, count: 1 };
    const target =
      crew * (packs.find((p) => p.size === Number(defaultPacks[i.id])) || packs[0]).edible;
    const chosen = packs.find((p) => p.size === Number(packSizes[i.id]));
    return (chosen ? [chosen] : packs)
      .map((p) => ({ ...p, count: Math.max(1, Math.round(target / p.edible)) }))
      .reduce((best, p) => {
        const miss = Math.abs(p.count * p.edible - target);
        const bestMiss = Math.abs(best.count * best.edible - target);
        return miss < bestMiss || (miss === bestMiss && p.count < best.count) ? p : best;
      });
  };
  const anchor =
    packaged.find((i) => i.id === anchorId) ||
    packaged.find((i) => i.id === 'passata') ||
    packaged[0];
  // Without a pack to anchor them, the dry ingredients simply scale with the crew.
  let scale = crew;
  if (anchor) {
    const pack = selectedPack(anchor);
    const reference =
      anchor.unit === 'уп.' ? productById[anchor.id].packages[0].edible : anchor.amount;
    scale = (pack.count * pack.edible) / reference;
  }
  const ingredients = resolved.map((i) => {
    const product = productById[i.id];
    if (product.packages) {
      const pack = selectedPack(i);
      return { ...i, amount: pack.count * pack.edible, unit: pack.unit, package: pack };
    }
    const scaled = i.amount * scale;
    let amount = Number(scaled.toFixed(2));
    if (i.unit === 'шт.' || i.unit === 'зубчик') amount = Math.max(1, Math.round(scaled));
    else if ((i.unit === 'г' || i.unit === 'мл') && scaled >= 20)
      amount = Math.round(scaled / 5) * 5;
    else if (i.unit === 'ч. л.') amount = Math.max(0.125, Math.round(scaled * 8) / 8);
    return { ...i, amount };
  });
  const legacyAdjustment =
    choices.tomatoPaste === 'passata' ? -100 : choices.tomatoPaste === 'tomato' ? -150 : 0;
  const hasTomatoAdjustment = resolved.some(
    (i) => i.originalId === 'tomatoPaste' && Number.isFinite(i.waterDelta),
  );
  const adjustment =
    resolved.reduce((sum, i) => sum + (i.waterDelta || 0), 0) +
    (hasTomatoAdjustment ? 0 : legacyAdjustment) +
    modules.reduce((sum, m) => sum + (m.waterDelta || 0), 0);
  const extraWater = resolved.reduce((sum, i) => sum + (i.waterExtra || 0) * scale, 0);
  const generated = recipe.generator
    ? generatorWater(recipe, choices, ingredients, modules, scale)
    : null;
  // A grain base of a generator measures its water by the mug rule like a grain recipe.
  const grainWater = generated?.profile.grainCooking
    ? absorptionWater(recipe, ingredients, extraWater, true)
    : null;
  const water =
    grainWater ??
    generated?.water ??
    absorptionWater(recipe, ingredients, extraWater) ??
    Math.max(
      (recipe.minWater || 0) * scale,
      Math.round((recipe.water + adjustment) * scale + extraWater),
    );
  // A chapter base may cook in its own vessel (porridge in a pot, rolls on a pan, a dry mix
  // with none); every fact below that depends on the vessel follows the base.
  const vessel = generated?.profile.vessel ?? recipe.vessel;
  // A tea bag weighs about 2 g and a nori sheet 3 g; a piece count of anything else defaults to 70 g.
  const unitMass = { carrot: 100, onion: 80, garlic: 4, eggs: 55, eggsCold: 55, tea: 2, nori: 3 };
  let weight = ingredients.reduce(
    (sum, i) =>
      sum +
      (i.package
        ? i.package.edible * i.package.count
        : i.unit === 'г' || i.unit === 'мл'
          ? i.amount
          : i.unit === 'шт.' || i.unit === 'зубчик'
            ? i.amount * (unitMass[i.id] || 70)
            : i.amount * 4),
    0,
  );
  weight += water * (vessel === 'cold' ? 0 : 0.7);
  const yieldGrams = Math.max(10, Math.round(weight / 10) * 10);
  // Minutes with the burner lit: a base's own estimate where the dish rests or soaks off the
  // heat, otherwise its whole time; additions that take minutes take them at the stove.
  const hot = vessel !== 'cold';
  const timeDeltas = resolved.reduce((n, i) => n + (i.timeDelta || 0), 0);
  const burner = hot
    ? (generated?.profile.burner ?? recipe.burner ?? generated?.profile.time ?? recipe.time) +
      timeDeltas +
      modules.reduce((n, m) => n + (m.extraBurner ?? m.extraMinutes ?? 0), 0)
    : 0;
  // A crew's bigger pot needs about 6 more minutes per extra kilogram to come to the boil;
  // a pan fries in batches, so each extra person adds half the frying time.
  const crewMinutes =
    !hot || crew === 1
      ? 0
      : vessel === 'pan'
        ? Math.round(burner * 0.5 * (crew - 1))
        : Math.round(((yieldGrams * (crew - 1)) / crew / 1000) * 6);
  return {
    ingredients,
    crew,
    title: recipeTitle(recipe, choices, moduleIds),
    generator: generated,
    anchorId: anchor?.id || null,
    scale,
    water,
    yieldGrams,
    packaged,
    modules,
    vessel,
    // How rough a sea the dish copes with, per base: a thermos method overrides it (`byBase`).
    seaState: generated?.profile.seaState ?? recipe.seaState,
    // A pan dish that also works in a deep pot, which is what makes it fit to cook underway.
    potInstead: Boolean(generated?.profile.potInstead ?? recipe.potInstead),
    drink: Boolean(recipe.drink),
    // A dry snack is measured out, not cooked: no notes on perishable leftovers.
    drySnack: Boolean(generated?.profile.drySnack ?? recipe.drySnack),
    meal: modules.find((m) => m.meal)?.meal || generated?.profile.meal || recipe.meal,
    // A generator dish or base may be more or less filling than the chapter as a whole,
    // and may carry its own galley note.
    satiety: generatedFact(recipe, generated, modules, 'satiety'),
    tip: generatedFact(recipe, generated, modules, 'tip'),
    time:
      (generated?.profile.time ?? recipe.time) +
      timeDeltas +
      modules.reduce((n, m) => n + (m.extraMinutes || 0), 0) +
      crewMinutes,
    burner: burner + crewMinutes,
    active:
      (generated?.profile.active ?? recipe.active) +
      modules.reduce((n, m) => n + (m.extraActive || 0), 0),
    shore:
      recipe.shore ||
      modules.some((m) => m.shore) ||
      ingredients.some((i) => productById[i.id].state === 'shore'),
    eggConditional: ingredients.some((i) => ['eggs', 'eggsCold'].includes(i.id)),
    prepWater:
      Math.round((recipe.prepWater || generated?.profile.prepWater || 0) * scale) +
      // Rinsing rice or lentils: about 100 ml per person's portion.
      (ingredients.some((i) => ['rice', 'lentils'].includes(i.id)) ? 100 * crew : 0) +
      Math.round(
        modules.reduce(
          (n, m) =>
            n +
            (m.prepWater || 0) *
              (m.prepWaterProduct
                ? (ingredients.find((i) => i.id === m.prepWaterProduct)?.amount || 0) /
                  m.prepWaterReference
                : scale),
          0,
        ),
      ),
  };
}

// Sea states from calm to rough: at anchor (a flat pan is fine), underway (a pot under its lid)
// and heavy weather (no stove, only boiling water, or a thermos). A dish fit for a rougher sea
// also does in a calmer one.
export const seaStates = ['calm', 'underway', 'heavy'];
export function seaFits(prepared, level = 'calm') {
  return seaStates.indexOf(prepared.seaState) >= seaStates.indexOf(level);
}

// The variant of a recipe to offer in this sea: the given one when it fits, otherwise, for a
// chapter, the first that fits and keeps every picked product — the same dish cooked another
// way (buckwheat in a thermos), a named dish, then a base. Each candidate keeps the given
// substitutes and is also tried with each method that overrides its base (`byBase`). With
// `sameDish`, only the given dish and its methods are tried (a searched dish). Null when
// nothing fits.
export function seaVariant(recipe, context = {}, level = 'calm', selectedIds = [], options = {}) {
  const prepare = (c) => prepareRecipe(recipe, c.choices, c.packSizes, c.anchorId, c.modules);
  if (seaFits(prepare(context), level)) return context;
  if (!recipe.generator) return null;
  const { choiceKey, bases, dishes = [] } = recipe.generator;
  const choices = context.choices || {};
  const modules = context.modules || [];
  const variant = (base, ids) => {
    const next = { ...choices, [choiceKey]: base };
    return { ...context, choices: next, modules: normalizeSelection(recipe, next, ids) };
  };
  const current = choices[choiceKey] || bases[0].id;
  const dishesAndBases = options.sameDish
    ? []
    : [
        ...dishes.filter((dish) => dish.base).map((dish) => [dish.base, dish.modules || []]),
        ...bases.map((base) => [base.id, modules]),
        ...bases.map((base) => [base.id, []]),
      ];
  const candidates = [[current, modules], ...dishesAndBases].flatMap(([base, ids]) => [
    variant(base, ids),
    ...recipe.modules
      .filter((m) => m.byBase?.[base] && !ids.includes(m.id))
      .map((m) => variant(base, [...ids, m.id])),
  ]);
  const keeps = (c, prepared) =>
    selectedIds.every((id) => prepared.ingredients.some((i) => i.id === id)) &&
    // A dish cooked another way keeps every addition it is named after.
    (!options.sameDish || modules.every((id) => c.modules.includes(id)));
  return (
    candidates.find((c) => {
      const prepared = prepare(c);
      return seaFits(prepared, level) && keeps(c, prepared);
    }) || null
  );
}

// The margin's and the PNG card's note on cooking in a seaway, one whole sentence per case.
export function seaNote(prepared) {
  if (prepared.seaState === 'heavy') {
    if (prepared.vessel === 'cold') return 'Свежая погода: без плиты';
    if (prepared.generator?.profile.thermos) return 'Свежая погода: кипяток и термос';
    // A kettle drink only boils water, unless cocoa is made on UHT milk heated in a pot.
    return prepared.generator?.profile.kettle && !prepared.ingredients.some((i) => i.id === 'milk')
      ? 'Свежая погода: только кипяток'
      : 'Свежая погода: несколько минут на огне';
  }
  if (prepared.seaState === 'underway')
    return prepared.potInstead
      ? 'На ходу: в глубокой кастрюле вместо сковороды'
      : 'На ходу: в кастрюле под крышкой';
  return 'Только на стоянке: нужна плоская сковорода';
}

export function shoppingItems(plan, pantry, manual = []) {
  const inventory = new Set(pantry);
  const lines = new Map();
  const add = (item, multiplier = 1) => {
    if (!productById[item.id] || inventory.has(item.id)) return;
    const pack = item.package;
    const unit = pack ? 'уп.' : item.unit;
    const key = pack ? `${item.id}:уп.:${pack.size}${pack.unit}` : `${item.id}:${unit}`;
    const line = lines.get(key) || {
      id: item.id,
      amount: 0,
      unit,
      key,
      ...(pack ? { package: { ...pack } } : {}),
    };
    line.amount +=
      (pack ? (item.unit === 'уп.' ? item.amount : pack.count || 1) : item.amount) * multiplier;
    lines.set(key, line);
  };
  for (const entry of plan)
    for (const ingredient of entry.ingredients) add(ingredient, entry.count);
  for (const item of manual) add(item);
  return [...lines.values()];
}
export function formatAmount(amount, unit) {
  if (unit === 'ч. л.') {
    const fractions = {
      0.125: '⅛',
      0.25: '¼',
      0.375: '⅜',
      0.5: '½',
      0.625: '⅝',
      0.75: '¾',
      0.875: '⅞',
    };
    const fraction = fractions[Number((amount % 1).toFixed(3))];
    if (fraction) return `${Math.floor(amount) || ''}${fraction} ${unit}`;
  }
  return `${Number(amount.toFixed(2)).toLocaleString('ru-RU')} ${unit}`;
}
export function formatShoppingAmount(item) {
  return item.package
    ? `${item.amount} уп. × ${formatAmount(item.package.size, item.package.unit)}`
    : formatAmount(item.amount, item.unit);
}

export function recipeSteps(recipe, choices = {}, moduleIds = [], prepared = null) {
  if (recipe.generator)
    return generatedSteps(recipe, prepared || prepareRecipe(recipe, choices, {}, null, moduleIds));
  const calculated = prepared || prepareRecipe(recipe, choices, {}, null, moduleIds);
  if (recipe.grainCooking) return guidedGrainSteps(recipe, calculated);
  const hydration = calculated.ingredients
    .filter((i) => i.id === 'soy' && i.waterExtra)
    .reduce((sum, i) => sum + i.waterExtra * calculated.scale, 0);
  const steps = recipe.steps.map((original, index) => {
    let step = original;
    if (choices.tomatoPaste === 'passata') {
      step = step.replace(/томатную пасту/g, 'всю пассату из выбранной упаковки');
      if (/^[^.]*пассату[^.]*\./.test(step) && /^[^.]*[Пп]рогрейте/.test(step)) {
        step = step.replace(
          /^[^.]*\./,
          'Прогрейте масло и ароматическую основу. Влейте всю пассату из выбранной упаковки; жидкие томаты не обжаривают как концентрат.',
        );
      }
    }
    if (choices.tomatoPaste === 'ketchup')
      step = step.replace(/томатную пасту/g, 'выбранный кетчуп');
    if (choices.tomatoPaste === 'tomato')
      step = step.replace(/томатную пасту/g, 'нарезанные свежие томаты');
    if (index === 0 && choices.carrot === 'driedCarrot')
      step =
        'Восстановите сушёную морковь: быстро восстанавливаемые хлопья пойдут с водой, обычным кусочкам нужно предварительное замачивание. Прогрейте масло и ароматическую основу; морковь добавьте с крупой и водой.';
    if (choices.aromatics === 'onion') {
      step = step.replace(/сухую смесь/g, 'обжаренный нарезанный лук');
      if (index === 0) step = 'Сначала нарежьте лук и обжарьте 3–5 минут. ' + step;
    }
    const tomatoBase = recipe.ingredients.find((i) =>
      ['passata', 'tomato', 'ketchup'].includes(i.id),
    );
    if (tomatoBase?.id === 'passata' && choices.passata === 'tomatoPaste')
      step = step.replace(/пассату/g, 'томатную пасту, разведённую рассчитанной водой');
    if (tomatoBase?.id === 'passata' && choices.passata === 'ketchup')
      step = step.replace(/пассату/g, 'кетчуп с рассчитанной водой');
    if (tomatoBase?.id === 'passata' && choices.passata === 'tomato')
      step = step.replace(/пассату/g, 'нарезанные свежие томаты');
    return step;
  });
  const result = hydration
    ? [
        `До начала готовки восстановите быстрый соевый текстурат по пачке. На это отберите около ${Math.round(hydration)} мл из рассчитанного общего объёма воды. Для самой основы используйте оставшуюся воду; при другом соотношении на пачке скорректируйте расчёт.`,
      ]
    : [];
  const modules = selectedRecipeModules(recipe, moduleIds);
  if (hydration)
    for (let n = 0; n < steps.length; n++)
      steps[n] = steps[n].replace(/рассчитанную воду/g, 'оставшуюся воду из расчётного объёма');
  for (let n = 0; n < steps.length; n++) {
    result.push(...modules.filter((m) => m.beforeStep === n).map((m) => m.instruction));
    result.push(steps[n]);
  }
  result.push(...modules.filter((m) => m.beforeStep === undefined).map((m) => m.instruction));
  return result;
}

export function recipeProductIds(recipe, includeModules = true) {
  const ingredients = [
    ...coreIngredients(recipe),
    ...(includeModules
      ? (recipe.modules || []).flatMap((m) => [
          ...m.ingredients,
          ...Object.values(m.ingredientsByBase || {}).flat(),
        ])
      : []),
  ];
  return [...new Set(ingredients.flatMap((i) => [i.id, ...i.alternatives.map((a) => a.id)]))];
}
export function recipeMatches(recipe, selectedIds = []) {
  if (!selectedIds.every((id) => recipeProductIds(recipe).includes(id))) return false;
  const inferred = choicesForSelection(recipe, selectedIds);
  const ids = effectiveIngredients(recipe, inferred.modules, inferred.choices).map(
    (i) => resolveIngredient(i, inferred.choices[i.id]).id,
  );
  return selectedIds.every((id) => ids.includes(id));
}
export function choicesForSelection(recipe, selectedIds = [], pantry = []) {
  const has = (id) => (i) => i.id === id || i.alternatives.some((a) => a.id === id);
  // Picked products that neither the recipe nor the chosen generator base brings select a
  // module: canned meat is the potato stew's own, but a module for braised cabbage.
  const modulesFor = (base) => [
    ...new Set(
      selectedIds
        .filter(
          (id) => !recipe.ingredients.some(has(id)) && !(base?.ingredients || []).some(has(id)),
        )
        .map((id) => recipe.modules?.find((m) => m.ingredients.some(has(id)))?.id)
        .filter(Boolean),
    ),
  ];
  // Substitutes the reader picked or keeps in the pantry instead of the listed product.
  const substitutes = (base, modules) => {
    const choices = { ...base };
    for (const i of effectiveIngredients(recipe, modules, base)) {
      const chosen =
        selectedIds.find((id) => has(id)(i)) ||
        (!pantry.includes(i.id) && i.alternatives.find((a) => pantry.includes(a.id))?.id);
      if (chosen && chosen !== i.id) choices[i.id] = chosen;
    }
    return choices;
  };
  if (!recipe.generator) {
    const modules = modulesFor(null);
    return { choices: substitutes({}, modules), modules };
  }
  // A generator takes the first base that keeps every inferred option within its rules;
  // a base that brings a picked product of its own comes first (oats → oat fritters).
  const { bases, choiceKey } = recipe.generator;
  const first = modulesFor(bases[0]);
  const choices = substitutes({}, first);
  const inferred = bases.find((base) => base.id === choices[choiceKey]);
  const owns = (base) => selectedIds.filter((id) => (base.ingredients || []).some(has(id))).length;
  for (const base of inferred ? [inferred] : [...bases].sort((a, b) => owns(b) - owns(a))) {
    const unique = modulesFor(base);
    const candidate = substitutes({ ...choices, [choiceKey]: base.id }, unique);
    const valid = normalizeSelection(recipe, candidate, unique);
    if (
      unique.every((id) => valid.includes(id)) &&
      !selectionIssues(recipe, candidate, valid).length
    )
      return { choices: candidate, modules: valid };
  }
  return { choices, modules: normalizeSelection(recipe, choices, first) };
}
export function storageDays(value) {
  const text = String(value).toLowerCase();
  const match = text.match(/\d+(?:[.,]\d+)?/);
  if (!match) return 0;
  const n = Number(match[0].replace(',', '.'));
  if (/мес/.test(text)) return n * 30;
  if (/нед/.test(text)) return n * 7;
  if (/дн|день/.test(text)) return n;
  if (/ч(?:\s|\s*\/|$)/.test(text)) return n / 24;
  return n;
}
export function sortProducts(items, key = 'name', direction = 'asc', pantry = []) {
  const value = (p) =>
    key === 'closed'
      ? storageDays(p.life)
      : key === 'after'
        ? storageDays(p.afterLife)
        : key === 'satiety'
          ? p.satiety === 'Добавка'
            ? Infinity
            : parseFloat(p.satiety)
          : key === 'owned'
            ? pantry.includes(p.id)
              ? 1
              : 0
            : p.name;
  return [...items].sort((a, b) => {
    const av = value(a),
      bv = value(b);
    const result =
      typeof av === 'string' ? av.localeCompare(bv, 'ru') : av === bv ? 0 : av > bv ? 1 : -1;
    return (direction === 'desc' ? -1 : 1) * result || a.name.localeCompare(b.name, 'ru');
  });
}
