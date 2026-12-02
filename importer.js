// Turns a recipe from another website (schema.org data or pasted text) into a What's cooking? recipe.
(() => {
  "use strict";
  // The Cloudflare Worker that fetches recipe pages for us (see worker/).
  const API = "https://whats-cooking-import.tristan-massicotte.workers.dev/";

  const decode = s => {
    const t = document.createElement("textarea");
    t.innerHTML = String(s ?? "").replace(/<[^>]+>/g, " ");
    return t.value.replace(/\s+/g, " ").trim();
  };
  // "1 1/2 cups" -> "1½ cups", "1/3" -> "⅓"
  const FRACS = { "1/2": "½", "1/3": "⅓", "2/3": "⅔", "1/4": "¼", "3/4": "¾", "1/8": "⅛" };
  const fixFractions = s => s
    .replace(/(\d)\s+(1\/2|1\/3|2\/3|1\/4|3\/4|1\/8)\b/g, (_, w, f) => w + FRACS[f])
    .replace(/\b(1\/2|1\/3|2\/3|1\/4|3\/4|1\/8)\b/g, f => FRACS[f])
    .replace(/(\d)\s+([½⅓⅔¼¾⅛])/g, "$1$2");
  const UNITS = [
    [/^(tablespoons?|tbsps?|tbs)\b\.?/i, "tbsp"], [/^T\b\.?/, "tbsp"], [/^(teaspoons?|tsps?)\b\.?/i, "tsp"], [/^t\b\.?/, "tsp"], [/^cups?\b\.?/i, "cups"],
    [/^(grams?|gr|g)\b\.?/i, "g"], [/^(kilograms?|kgs?)\b\.?/i, "kg"], [/^(millilit(re|er)s?|ml)\b\.?/i, "mL"], [/^(lit(re|er)s?|l)\b\.?/i, "L"],
    [/^(ounces?|oz)\b\.?/i, "oz"], [/^(pounds?|lbs?)\b\.?/i, "lb"], [/^cloves?\b/i, "cloves"],
  ];
  // Split "2 cups chopped onion" into amount "2 cups" and name "chopped onion"
  function splitIngredient(line) {
    let s = fixFractions(decode(line)).replace(/^[-•*▢☐□▪●✓\s]+/, "");
    const m = s.match(/^((?:\d+(?:[.,]\d+)?[½⅓⅔¼¾⅛]?|[½⅓⅔¼¾⅛])(?:\s?(?:-|–|to)\s?(?:\d+(?:[.,]\d+)?[½⅓⅔¼¾⅛]?|[½⅓⅔¼¾⅛]))?)\s*(.*)$/);
    if (!m) return { name: s, text: "" };
    let amount = m[1].replace(",", "."), rest = m[2];
    for (const [re, u] of UNITS) {
      const um = rest.match(re);
      if (um) { amount += " " + (u === "cups" && /^(1|½|⅓|⅔|¼|¾|⅛)$/.test(amount) ? "cup" : u); rest = rest.slice(um[0].length).trim(); break; }
    }
    // "2 cups minus 2 tablespoons flour" keeps the correction with the amount
    const pm = rest.match(/^((?:minus|plus)\s+[\d½⅓⅔¼¾⅛.]+\s+(?:tablespoons?|teaspoons?|tbsp|tsp|cups?|g|grams?|ml))\s+/i);
    if (pm) { amount += " " + pm[1].replace(/tablespoons?/i, "tbsp").replace(/teaspoons?/i, "tsp"); rest = rest.slice(pm[0].length); }
    rest = rest.replace(/^of\s+/i, "");
    return { name: rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : s, text: amount };
  }

  // Guess the grocery aisle from the ingredient name
  const AISLE_WORDS = [
    ["Frozen", /\bfrozen\b/],
    ["Spices", /\b(salt|pepper(corns)?|cumin|paprika|oregano|basil, dried|thyme|rosemary|cinnamon|nutmeg|chili powder|chilli powder|cayenne|turmeric|curry powder|garam masala|seasoning|spice|bay lea|red pepper flakes|garlic powder|onion powder|dried)\b/],
    ["Meat", /\b(chicken|beef|pork|turkey|lamb|bacon|sausage|ham|salmon|tuna|shrimp|prawn|cod|fish|steak|veal|chorizo|prosciutto)\b/],
    ["Dairy & eggs", /\b(milk|cheese|cheddar|mozzarella|parmesan|feta|yogh?urt|egg|eggs|butter|cream|sour cream|ricotta|buttermilk)\b/],
    ["Produce", /\b(onion|garlic|shallot|carrot|celery|potato|tomato|lettuce|spinach|kale|cabbage|pepper|zucchini|courgette|mushroom|broccoli|cauliflower|cucumber|avocado|lemon|lime|orange|apple|banana|berr(y|ies)|ginger|cilantro|coriander|parsley|basil|mint|dill|scallion|green onion|leek|squash|corn|herbs?|chili|jalape)\w*/],
    ["Grains & bakery", /\b(flour|bread|rice|pasta|spaghetti|penne|noodle|oats?|tortilla|bun|pita|couscous|quinoa|breadcrumb|panko|macaroni|baguette)\w*/],
    ["Canned & sauces", /\b(can|canned|broth|stock|sauce|paste|beans|chickpeas|lentils|salsa|ketchup|mustard|mayo|mayonnaise|soy|vinegar|coconut milk|tomatoes, crushed)\b/],
    ["Pantry", /\b(oil|sugar|honey|syrup|vanilla|baking (powder|soda)|yeast|cocoa|chocolate|nuts?|almonds?|peanut|walnuts?|raisins|cornstarch|water)\b/],
  ];
  const guessAisle = name => { const n = name.toLowerCase(); for (const [a, re] of AISLE_WORDS) if (re.test(n)) return a; return "Other"; };

  const isoMinutes = s => {
    const m = String(s || "").match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
    if (!m) return null;
    const v = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0);
    return v || null;
  };
  const fmtMinutes = v => v == null ? "" : v < 60 ? `${v} min` : `${Math.floor(v / 60)} h${v % 60 ? " " + (v % 60) + " min" : ""}`;
  const num = v => { const m = String(v ?? "").replace(",", ".").match(/\d+(\.\d+)?/); return m ? parseFloat(m[0]) : null; };
  const yieldOf = y => { const a = Array.isArray(y) ? y : [y]; for (const v of a) { const n = num(v); if (n && n < 100) return Math.round(n); } return null; };
  const imageOf = im => { if (!im) return ""; if (Array.isArray(im)) return imageOf(im[0]); if (typeof im === "object") return im.url || im.contentUrl || ""; return String(im); };

  function stepsOf(ins) {
    const out = [];
    const walk = (node, section) => {
      if (!node) return;
      if (typeof node === "string") { decode(node).split(/\n+|(?<=\.)\s+(?=\d+\.\s)/).forEach(t => t.trim() && out.push({ title: section || "", text: t.replace(/^\d+[.)]\s*/, "").trim() })); return; }
      if (Array.isArray(node)) { node.forEach(n => walk(n, section)); return; }
      const type = [].concat(node["@type"] || []).join(" ");
      if (/HowToSection/i.test(type)) { walk(node.itemListElement, decode(node.name)); return; }
      const t = decode(node.text || node.name || "");
      if (t) out.push({ title: section || "", text: t });
    };
    walk(ins);
    // keep the section name only on the first step of each section
    let last = null;
    return out.map(s => { const st = { title: s.title !== last ? s.title : "", time: "", text: s.text }; last = s.title; return st; });
  }

  const MEAT_RE = /\b(chicken|beef|pork|turkey|lamb|bacon|sausage|ham|salmon|tuna|shrimp|prawn|cod|fish|steak|veal|chorizo|prosciutto|anchov)/i;

  // Build a recipe in the same shape as the built-in ones. Nutrition from other sites is per *their* serving,
  // which we treat as a normal (70%) portion, so it's stored at big-eater size like the built-in recipes.
  function build({ name, description, image, yieldN, minutes, ingredients, steps, nutrition, category, src, site }) {
    const ing = ingredients.map(l => typeof l === "string" ? splitIngredient(l) : l).filter(i => i.name || i.text)
      .map(i => ({ name: i.name, text: i.text, key: null, qty: null, cat: guessAisle(i.name) }));
    const serves = yieldN || 4;
    const N = nutrition || {};
    const per = k => { const v = num(N[k]); return v == null ? null : Math.round(v / 0.7); };
    const kcal = per("calories");
    const breakfast = /breakfast|brunch|pancake|waffle|muffin|oat|granola|smoothie/i.test([].concat(category || []).join(" ") + " " + name);
    return {
      id: "imp-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      imported: true, src: src || "", site: site || "", img: image || "",
      meal: breakfast ? "bfast" : "main",
      name: name || "Imported recipe",
      tags: ["Imported"],
      ing, steps: steps.length ? steps : [{ title: "", time: "", text: "No steps were found. Check the original recipe." }],
      store: [],
      short: (description || "").slice(0, 240),
      time: fmtMinutes(minutes), minutes: minutes || null, hands: null, base: null,
      serves, portions: Math.round(serves * 0.7 * 100) / 100,
      kcal, p: kcal == null ? null : per("proteinContent"), c: kcal == null ? null : per("carbohydrateContent"),
      f: kcal == null ? null : per("fatContent"), fib: kcal == null ? null : per("fiberContent"),
      added: Date.now(),
    };
  }

  function fromSchema(r, url, meta = {}) {
    const minutes = isoMinutes(r.totalTime) || ((isoMinutes(r.prepTime) || 0) + (isoMinutes(r.cookTime) || 0)) || null;
    return build({
      name: decode(r.name || meta.title), description: decode(r.description || meta.description), image: imageOf(r.image) || meta.image,
      yieldN: yieldOf(r.recipeYield), minutes,
      ingredients: [].concat(r.recipeIngredient || r.ingredients || []).map(decode),
      steps: stepsOf(r.recipeInstructions), nutrition: r.nutrition, category: [].concat(r.recipeCategory || [], r.recipeCuisine || []),
      src: url, site: meta.site,
    });
  }

  // Pasted text: finds the "Ingredients" and "Instructions" headings, or guesses line by line.
  function fromText(raw, src = "") {
    const lines = String(raw).split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const H_ING = /^(ingredients?|ingrédients?|what you('ll)? need)\b[\s:]*$/i;
    const H_STEP = /^(instructions?|directions?|method|preparation|steps?|how to make( it)?|étapes|préparation)\b[\s:]*$/i;
    const H_STOP = /^(notes?|nutrition|tips?|equipment|video|reviews?|comments?)\b/i;
    const yieldN = (() => { for (const l of lines) { const m = l.match(/\b(serves|servings?|yield|makes|portions?|portions)\b\s*:?\s*(\d+)/i); if (m) return +m[2]; } return null; })();
    const minutes = (() => { for (const l of lines) { const m = l.match(/total(?: time)?\s*:?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?/i); if (m && (m[1] || m[2])) return (+m[1] || 0) * 60 + (+m[2] || 0); } return null; })();
    const iIng = lines.findIndex(l => H_ING.test(l)), iStep = lines.findIndex(l => H_STEP.test(l));
    const looksIng = l => l.length < 90 && /^(\d|[½⅓⅔¼¾⅛]|a pinch|pinch|salt|pepper|\d+\s?\/)/i.test(fixFractions(l.replace(/^[-•*▢☐□▪●✓\s]+/, "")));
    let name = lines.find(l => !H_ING.test(l) && !H_STEP.test(l) && !looksIng(l) && l.length < 100) || "Pasted recipe";
    let ing = [], steps = [];
    if (iIng >= 0) {
      const end = iStep > iIng ? iStep : lines.length;
      ing = lines.slice(iIng + 1, end).filter(l => !H_STOP.test(l) && !/^(for the|pour la)\b.*:?$/i.test(l) || looksIng(l));
      if (iIng > 0 && lines[0] && !looksIng(lines[0])) name = lines[0];
    }
    if (iStep >= 0) {
      const rest = lines.slice(iStep + 1); const stop = rest.findIndex(l => H_STOP.test(l));
      steps = (stop >= 0 ? rest.slice(0, stop) : rest).filter(l => !/^(step\s*)?\d+[.):]?$/i.test(l));
    }
    if (iIng < 0 || iStep < 0) {
      const body = lines.filter(l => l !== name && !H_ING.test(l) && !H_STEP.test(l));
      if (iIng < 0) ing = body.filter(looksIng);
      if (iStep < 0) steps = body.filter(l => !looksIng(l) && l.length > 25 && !ing.includes(l));
    }
    return build({
      name, description: "", image: "", yieldN, minutes, src,
      ingredients: ing,
      steps: steps.map(t => ({ title: "", time: "", text: t.replace(/^(step\s*)?\d+[.):]\s*/i, "") })),
      nutrition: null, category: name,
    });
  }

  async function fromUrl(url) {
    let res;
    try { res = await fetch(API + "?url=" + encodeURIComponent(url)); }
    catch { throw new Error("Couldn't reach the import service. Check your connection and try again."); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "The import didn't work for this link.");
    if (data.recipe) return { recipe: fromSchema(data.recipe, data.url, data.meta) };
    if (data.text) {
      const r = fromText((data.meta.title || "") + "\n" + data.text, data.url);
      if (data.meta.title) r.name = decode(data.meta.title).replace(/\s*[|–-].*$/, "");
      r.img = data.meta.image || ""; r.site = data.meta.site || "";
      return { recipe: r, guessed: true };
    }
    throw new Error("No recipe was found on that page.");
  }

  window.RecipeImport = { fromUrl, fromText, fromSchema, splitIngredient, guessAisle, MEAT_RE, configured: !API.includes("WORKERS_SUBDOMAIN") };
})();
