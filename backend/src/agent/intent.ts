import { normalizeAllergen } from '../services/policy.js';
import type { Plan } from './planner.js';
export type ProfileRules = { city: string; diet: string; allergens: string[] };
export type Previous = { text: string; state: string; result: Record<string, unknown> };
const groups: Record<string, string> = {
  shellfish: 'shellfish|prawns?|shrimp|crabs?|lobster',
  peanut: 'peanuts?|groundnuts?|moongphali',
  tree_nut: 'tree[ _-]?nuts?|almonds?|cashews?|walnuts?|pistachios?',
  soy: 'soy|soya|soybeans?|tofu',
  egg: 'eggs?|omelettes?',
  dairy: 'dairy|milk|paneer|cheese|butter|cream|curd|yogh?urt|ghee|lassi',
  gluten: 'gluten|wheat',
};
export function exclusions(text: string) {
  const avoid: string[] = [];
  for (const [key, pattern] of Object.entries(groups)) {
    const name = '(?:' + pattern + ')';
    const before = '(?:no|without|avoid|excluding|allergic to|allergy to|intolerant to|cannot eat|bina|skip)';
    if (
      new RegExp(
        '\\b' +
          before +
          '\\s+(?:[a-z_]+(?:,| and| or)?\\s+){0,3}' +
          name +
          '\\b|\\b' +
          name +
          '(?:[- ]free| nahi| allergy)\\b',
        'i',
      ).test(text)
    )
      avoid.push(key);
  }
  return avoid;
}
export function conflict(text: string, profile: ProfileRules, extra: string[]) {
  const blocked = [...profile.allergens, ...extra].map(normalizeAllergen);
  const requested = text
    .toLowerCase()
    .replace(/\b(?:no|avoid|without|allergic to|allergy to|intolerant to|bina)\s+\w+|\b\w+[- ]free\b/g, ' ');
  for (const [code, pattern] of Object.entries(groups)) {
    if (
      blocked.includes(normalizeAllergen(code)) &&
      new RegExp('\\b(' + pattern + ')\\b', 'i').test(requested)
    )
      return code;
  }
  if (profile.diet !== 'nonveg' && /\b(chicken|mutton|fish|lamb|prawns?|shrimp|beef|pork)\b/i.test(requested))
    return profile.diet === 'veg' ? 'vegetarian' : profile.diet;
  if (['veg', 'jain'].includes(profile.diet) && /\b(egg|omelette)\b/i.test(requested)) return profile.diet;
}

const words: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const quantity = '(\\d+|' + Object.keys(words).join('|') + ')';
export function filtersFor(text: string) {
  const filters: NonNullable<Plan['filters']> = {};
  const plain = text.toLowerCase().replace(/(\d),(?=\d{3})/g, '$1');
  const price =
    /\b(under|below|up to|upto|max(?:imum)?|budget(?: of)?|within)\s*(?:[₹:]|rs\.?|inr)?\s*(\d+)\b(?!\s*(?:minutes?|mins?))/i.exec(
      plain,
    );
  if (price)
    filters.max_price = Math.max(0, Number(price[2]) - Number(['under', 'below'].includes(price[1])));
  const eta = /\b(\d+)\s*(?:minutes?|mins?)\b/.exec(plain);
  if (eta) filters.max_eta_minutes = Number(eta[1]);
  if (/\b(mild|less spicy|not (?:too )?spicy|non-spicy)\b/.test(plain)) filters.max_spice_level = 2;
  else if (/\bspicy\b/.test(plain)) filters.min_spice_level = 3;
  if (/\bveg(?:etarian)?\b/.test(plain) && !/non[- ]?veg/.test(plain)) filters.vegetarian_only = true;
  if (/\bjain\b/.test(plain)) filters.jain_only = true;
  const cuisine = /\b(chinese|south indian|north indian|street food|seafood|desserts?)\b/.exec(plain);
  if (cuisine) filters.cuisine = cuisine[1];
  return filters;
}

export function localPlan(text: string): Plan | undefined {
  const line = text
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/^please /, '');
  const filters = filtersFor(line);
  if (/^(?:order|buy|get me|add)\b.*\bor\b/.test(line))
    return { action: 'clarify', question: 'Which of those options should I choose?' };
  if (/^(?:make|set|change)\b.*\b(?:zero|0|-[0-9]+)\b/.test(line))
    return { action: 'clarify', question: 'What quantity between 1 and 20 would you like?' };
  if (
    /^(?:i(?:'m| am) hungry|something(?: nice| good)?|recommend something(?: nice| good)?|surprise me|help me choose|i want food|order(?: food| something)?)$/.test(
      line,
    )
  )
    return { action: 'clarify', question: 'What dish or cuisine would you like?' };
  const swap = /^(?:swap|replace|trade) (?:the )?(.+?) (?:for|with|to) (.+)$/.exec(line);
  if (swap)
    return {
      action: 'edit_cart',
      filters,
      items: [
        { query: swap[1], operation: 'remove', quantity: 1 },
        { query: swap[2], operation: 'add', quantity: 1 },
      ],
    };
  const command = /^(?:order|buy|purchase|get me|add|remove|delete|make|set|change)\b/.test(line);
  const browse = /^(?:show|find|search|suggest|recommend|i want|i would like|what|can i get)\b/.test(line);
  const countFor = new RegExp('\\bfor ' + quantity + '$').exec(line);
  if (
    !command &&
    !browse &&
    !countFor &&
    !Object.keys(filters).length &&
    !exclusions(line).length &&
    !/ please$/.test(line)
  )
    return;
  if (
    /\b(or|except|instead|unless|don['’]?t|do not|not only|vegan|rated|rating|cheapest|best|above|between)\b/.test(
      line,
    )
  )
    return;
  const order = command || !!countFor;
  if (order && /\b(?:no|without|avoid)\s+[a-z]+/.test(line) && !exclusions(line).length)
    return { action: 'clarify', question: 'Which ingredient should I exclude?' };
  const clean = line
    .replace(/\b(?:i am |i'm )?(?:allergic to|intolerant to|avoid|without|no)\s+[a-z_]+/g, ' ')
    .replace(/\b\w+[- ]free\b/g, ' ')
    .replace(
      /\b(?:under|below|up to|upto|max(?:imum)?|budget(?: of)?|within)\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*/g,
      ' ',
    )
    .replace(/\b\d+\s*(?:minutes?|mins?)\b/g, ' ')
    .replace(
      /\b(?:that|in|arrives?|reach|delivered|delivery|please|whatever they recommend|for the office|to my cart|from my cart|for my team|i am|i'm)\b/g,
      ' ',
    )
    .replace(
      /\b(?:non[- ]?vegetarian|vegetarian|veg|jain|spicy|mild|light|food|meal|lunch|dinner|breakfast|something|anything|dish(?:es)?)\b/g,
      ' ',
    )
    .replace(filters.cuisine ?? '', '')
    .replace(/\s+/g, ' ')
    .replace(/[, ]+$/, '')
    .trim();
  const parts = clean.split(/\s+and\s+|\s*,\s*|\s*\+\s*/).filter(Boolean);
  if (parts.length > 4) return { action: 'clarify', question: 'Which four dishes should I start with?' };
  const items: NonNullable<Plan['items']> = [];
  for (const part of parts.length ? parts : ['']) {
    const change = new RegExp(
      '^(?:make (.+?)|set (?:the )?quantity to|change (?:it|the quantity) to) ' + quantity + '$',
    ).exec(part);
    if (change) {
      const n = words[change[2]] ?? Number(change[2]);
      if (n < 1 || n > 20)
        return { action: 'clarify', question: 'What quantity between 1 and 20 would you like?' };
      items.push({ query: change[1] || 'it', quantity: n, operation: 'set' });
      continue;
    }
    if (/^(make|set|change)\b/.test(part)) return;
    const op = /^(remove|delete)\b/.test(part) ? 'remove' : 'add';
    let q = part
      .replace(
        /^(order|buy|purchase|get me|add|remove|delete|i want|i would like|show me|show|find|search for|suggest|recommend|can i get)\b\s*/,
        '',
      )
      .replace(/^(?:a|an|the) /, '');
    const count = new RegExp('^' + quantity + '(?: |$)').exec(q) ?? countFor;
    if (count) q = q.replace(count[0], '').trim();
    const n = count ? (words[count[1]] ?? Number(count[1])) : 1;
    if (n < 1 || n > 20)
      return { action: 'clarify', question: 'What quantity between 1 and 20 would you like?' };
    if (q === 'in' || q === 'a' || q === 'an') q = '';
    if (!q && !Object.keys(filters).length && !exclusions(line).length)
      return { action: 'clarify', question: 'Which dish would you like?' };
    items.push({ query: q || 'something', quantity: n, operation: op });
  }
  if (!order) return { action: 'search', query: items[0].query, filters };
  return { action: items.some((i) => i.operation !== 'add') ? 'edit_cart' : 'build_cart', items, filters };
}
