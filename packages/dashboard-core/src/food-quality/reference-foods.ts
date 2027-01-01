import type { DiscretionaryType, FoodQualityCategory, FoodQualityConfidence, NovaGroup } from "./types";

// Reference foods for the Tistra Food Quality Framework v1: data only, no
// logic. classify.ts finds the longest phrase that appears in a food's name
// as whole words; on a tie, the one nearest the end wins, since English puts
// the food last ("apple pie" is a pie).
//
// Foods whose name alone doesn't settle it (pizza, burgers, yoghurt, coffee)
// are NOT here. They're in ambiguities.ts, with the question that settles
// them.
//
// How to add a food: put its name in the group it belongs to. Spelling
// variants in names.ts and plurals are handled for you. Then add it to the
// test dataset (src/__tests__/food-quality-dataset.ts). If the change would
// alter how already-classified foods come out, raise
// FOOD_QUALITY_FRAMEWORK_VERSION too.

export interface ReferenceGroup {
  id: string;
  category: Exclude<FoodQualityCategory, "MIXED" | "UNKNOWN">;
  /** Null when the name doesn't tell: a cake may be NOVA 3 or 4. */
  nova: NovaGroup | null;
  /** NOVA when it's known to be homemade, if that differs. */
  novaHomemade?: NovaGroup;
  type?: DiscretionaryType;
  /** HIGH unless said otherwise. */
  confidence?: FoodQualityConfidence;
  /** Has no meaningful calories, so nothing counts, whatever the estimate. */
  zeroCalorie?: boolean;
  /** Counts as alcohol, which is also totalled by itself. */
  alcohol?: boolean;
  reason: string;
  match: string[];
}

export const REFERENCE_FOODS: ReferenceGroup[] = [
  // ---- Whole foods --------------------------------------------------------
  {
    id: "fruit",
    category: "WHOLE_FOOD",
    nova: 1,
    reason: "Whole fruit. Its natural sugar doesn't count.",
    match: [
      "fruit", "fruit salad", "fruit bowl", "mixed fruit", "frozen fruit", "frozen berries", "apple", "banana", "mango", "papaya", "orange",
      "mandarin", "guava", "grapes", "watermelon", "melon", "muskmelon", "pineapple", "pomegranate", "strawberry", "blueberry", "raspberry",
      "berries", "kiwi", "pear", "peach", "plum", "cherry", "lychee", "litchi", "jackfruit", "dragon fruit", "durian", "rambutan", "longan",
      "mangosteen", "chikoo", "sapota", "custard apple", "fig", "dates", "raisins", "prunes", "apricot", "dried fruit", "avocado",
      "coconut", "tender coconut", "coconut water", "lemon", "lime", "grapefruit", "pomelo", "jamun",
    ],
  },
  {
    id: "vegetables",
    category: "WHOLE_FOOD",
    nova: 1,
    reason: "Vegetables.",
    match: [
      "vegetables", "veggies", "veg", "salad", "green salad", "lettuce", "cucumber", "tomato", "onion", "carrot", "spinach", "palak", "broccoli",
      "cauliflower", "gobi", "cabbage", "green beans", "peas", "mushroom", "capsicum", "bell pepper", "peppers", "sweet potato", "potato",
      "boiled potato", "mashed potato", "aloo", "corn", "sweet corn", "pumpkin", "bottle gourd", "lauki", "bitter gourd", "karela", "okra",
      "bhindi", "eggplant", "brinjal", "baingan", "beetroot", "radish", "zucchini", "asparagus", "kale", "bok choy", "pak choi", "kangkong",
      "morning glory", "sprouts", "bean sprouts", "edamame", "seaweed", "basil", "herbs", "garlic", "ginger", "chilli", "greens", "celery",
      "methi", "turnip", "drumstick", "olives",
    ],
  },
  {
    id: "eggs_meat_fish",
    category: "WHOLE_FOOD",
    nova: 1,
    reason: "Fresh eggs, meat or fish.",
    match: [
      "egg", "boiled egg", "poached egg", "fried egg", "egg whites", "chicken", "chicken breast", "grilled chicken", "roast chicken", "fish",
      "grilled fish", "steamed fish", "salmon", "tuna", "cod", "sardines", "mackerel", "prawns", "shrimp", "mutton", "lamb", "beef", "pork",
      "steak", "turkey", "duck", "crab", "squid", "minced meat", "keema", "fresh meat", "meat",
    ],
  },
  {
    id: "pulses_grains",
    category: "WHOLE_FOOD",
    nova: 1,
    reason: "Whole grains or pulses.",
    match: [
      "rice", "chawal", "steamed rice", "white rice", "brown rice", "red rice", "basmati rice", "jasmine rice", "sticky rice", "lentils", "beans",
      "black beans", "kidney beans", "chickpeas", "chana", "kala chana", "roasted chana", "moong", "moong sprouts", "rajma", "soybeans",
      "quinoa", "oats", "oatmeal", "porridge", "overnight oats", "millet", "ragi", "jowar", "bajra", "barley", "daliya", "dalia", "buckwheat",
      "couscous", "bulgur", "makhana",
    ],
  },
  {
    id: "nuts_seeds",
    category: "WHOLE_FOOD",
    nova: 1,
    reason: "Nuts and seeds are energy-dense but nutritious, so they don't count.",
    match: [
      "nuts", "mixed nuts", "almond", "cashew", "walnut", "pistachio", "peanuts", "roasted peanuts", "hazelnut", "pecan", "macadamia",
      "brazil nut", "pine nuts", "seeds", "mixed seeds", "chia", "chia seeds", "flax seeds", "flaxseed", "pumpkin seeds", "sunflower seeds",
      "sesame", "trail mix",
    ],
  },
  {
    id: "plain_dairy",
    category: "WHOLE_FOOD",
    nova: 1,
    reason: "Plain dairy.",
    match: [
      "milk", "plain milk", "skimmed milk", "toned milk", "whole milk", "cow milk", "curd", "dahi", "plain yoghurt", "natural yoghurt",
      "greek yoghurt", "plain greek yoghurt", "hung curd", "buttermilk", "chaas", "chaach", "kefir",
    ],
  },
  {
    id: "plain_drinks",
    category: "WHOLE_FOOD",
    nova: 1,
    reason: "An unsweetened drink.",
    match: [
      "water", "sparkling water", "soda water", "black coffee", "espresso", "americano", "long black", "kopi o kosong", "green tea",
      "black tea", "herbal tea", "chamomile tea", "peppermint tea", "unsweetened tea", "unsweetened iced tea", "lemon water", "jeera water",
      "tea without sugar", "coffee without sugar", "sugar free tea", "sugar free coffee",
    ],
  },
  {
    id: "popcorn",
    category: "WHOLE_FOOD",
    nova: 1,
    confidence: "MEDIUM",
    reason: "Popped corn is a whole grain.",
    match: ["popcorn", "air popped popcorn", "homemade popcorn", "plain popcorn", "salted popcorn"],
  },

  // ---- Traditional preparations -------------------------------------------
  {
    id: "indian_meals",
    category: "TRADITIONAL_PREPARATION",
    nova: 3,
    reason: "A traditional dish made from ordinary ingredients.",
    match: [
      "dal", "dal rice", "dal chawal", "rajma chawal", "rajma rice", "chole rice", "dal tadka", "dal fry", "dal makhani", "roti", "chapati", "phulka", "bhakri", "rotla", "naan", "butter naan",
      "garlic naan", "kulcha", "paratha", "aloo paratha", "gobi paratha", "thepla", "puri", "poori", "puri bhaji", "pav bhaji", "bhatura",
      "chole", "chole bhature", "chana masala", "idli", "dosa", "masala dosa", "uttapam", "appam", "puttu", "pongal", "poha", "upma",
      "khichdi", "sabudana khichdi", "vada", "medu vada", "sambar vada", "dahi vada", "biryani", "pulao", "pilaf", "jeera rice", "curd rice",
      "lemon rice", "tamarind rice", "bisi bele bath", "curry", "sabzi", "sabji", "bhaji", "masala", "korma", "kofta", "paneer",
      "palak paneer", "paneer curry", "paneer tikka", "paneer butter masala", "paneer bhurji", "kadai paneer", "shahi paneer", "butter chicken",
      "chicken curry", "chicken tikka", "chicken tikka masala", "tandoori chicken", "tandoori", "rogan josh", "nihari", "haleem", "fish curry",
      "egg curry", "egg bhurji", "keema curry", "kebab", "seekh kebab", "sambar", "rasam", "kadhi", "raita", "chutney", "pickle", "achar",
      "dhokla", "khandvi", "khakhra", "thali", "chilla", "cheela", "besan chilla", "moong dal chilla", "undhiyu", "misal", "usal", "sattu",
      "litti chokha", "pesarattu", "akki roti", "ragi mudde", "ragi dosa", "kothu parotta", "parotta", "papad", "bhel", "bhel puri",
    ],
  },
  {
    id: "asian_meals",
    category: "TRADITIONAL_PREPARATION",
    nova: 3,
    reason: "A traditional dish made from ordinary ingredients.",
    match: [
      "nasi lemak", "nasi goreng", "nasi padang", "mee goreng", "mee siam", "mee rebus", "hokkien mee", "char kway teow", "kway teow",
      "chicken rice", "hainanese chicken rice", "duck rice", "char siew rice", "economy rice", "cai png", "laksa", "bak kut teh", "rendang",
      "beef rendang", "satay", "gado gado", "soto ayam", "sambal", "otak otak", "popiah", "yong tau foo", "fish soup", "sliced fish soup",
      "bee hoon", "wonton noodles", "wanton mee", "wonton soup", "ban mian", "pho", "bun cha", "banh mi", "summer roll", "fresh spring roll",
      "green curry", "thai green curry", "red curry", "massaman curry", "tom yum", "tom kha", "pad thai", "pad kra pao", "basil chicken",
      "som tam", "papaya salad", "larb", "dim sum", "dumpling", "momo", "gyoza", "siew mai", "har gow", "char siu bao", "bao", "steamed bun",
      "congee", "fried rice", "egg fried rice", "stirfry", "stirfry vegetables", "hakka noodles", "chow mein", "lo mein", "udon", "soba",
      "japchae", "bibimbap", "kimchi", "kimchi fried rice", "bulgogi", "sushi", "sashimi", "onigiri", "poke bowl", "teriyaki chicken",
      "donburi", "katsu curry", "miso soup", "adobo", "chicken adobo", "sinigang", "pancit", "kaya toast", "manchurian", "gobi manchurian",
      "chilli paneer", "chilli chicken", "fish ball noodles", "roti canai", "roti prata", "murtabak", "thosai",
    ],
  },
  {
    id: "western_meals",
    category: "TRADITIONAL_PREPARATION",
    nova: 3,
    reason: "A freshly prepared dish made from ordinary ingredients.",
    match: [
      "spaghetti bolognese", "spaghetti carbonara", "pasta salad", "risotto", "paella", "roast dinner", "roast beef", "roast vegetables",
      "roasted vegetables", "grilled vegetables", "soup", "tomato soup", "chicken soup", "lentil soup", "vegetable soup", "minestrone",
      "stew", "beef stew", "chilli con carne", "casserole", "quiche", "omelette", "scrambled eggs", "shakshuka", "frittata", "french toast",
      "pancakes", "crepe", "hummus", "falafel", "tabbouleh", "greek salad", "caesar salad", "chicken salad", "tuna salad", "coleslaw",
      "guacamole", "salsa", "taco", "burrito", "burrito bowl", "quesadilla", "fajitas", "enchiladas", "shawarma", "gyro", "souvlaki",
      "doner kebab", "ratatouille", "mashed potatoes", "baked potato", "jacket potato", "roast potatoes", "meatballs", "shepherds pie",
      "cottage pie", "baked beans", "avocado toast", "bruschetta", "buddha bowl", "grain bowl", "salad bowl", "chicken bowl", "rice bowl",
      "egg sandwich", "bacon", "ham", "fried fish", "fish fry",
    ],
  },
  {
    id: "plain_breads",
    category: "TRADITIONAL_PREPARATION",
    nova: 3,
    confidence: "MEDIUM",
    reason: "Plain bread, eaten as part of a meal.",
    match: [
      "bread", "toast", "white bread", "sourdough", "sourdough bread", "baguette", "ciabatta", "focaccia", "pita", "pita bread", "tortilla",
      "bun", "pav", "bagel", "english muffin", "garlic bread", "flatbread", "lavash", "pizza dough", "fresh dough",
    ],
  },
  {
    id: "cheese",
    category: "TRADITIONAL_PREPARATION",
    nova: 3,
    reason: "Plain cheese. Its saturated fat and salt are tracked separately.",
    match: ["cheese", "mozzarella", "cheddar", "feta", "parmesan", "cottage cheese", "ricotta", "halloumi", "goat cheese", "brie", "gouda", "cream cheese"],
  },
  {
    id: "cooking_fats",
    category: "TRADITIONAL_PREPARATION",
    nova: 2,
    reason: "Ordinary cooking fat. It's in your calories and fat, not this budget.",
    match: ["butter", "ghee", "oil", "cooking oil", "olive oil", "coconut oil", "mustard oil", "coconut milk", "cream", "tadka", "tempering", "vinaigrette", "salad dressing", "dressing", "tahini", "pesto"],
  },
  {
    id: "sauces",
    category: "TRADITIONAL_PREPARATION",
    nova: null,
    confidence: "MEDIUM",
    reason: "A sauce eaten as part of a meal.",
    match: ["tomato sauce", "pasta sauce", "marinara", "gravy", "soy sauce", "fish sauce", "oyster sauce", "chilli sauce", "hot sauce", "mustard", "sauce", "ketchup", "mayonnaise", "mayo", "curry paste", "stock", "salt", "spices"],
  },
  {
    id: "juices",
    category: "TRADITIONAL_PREPARATION",
    nova: 1,
    confidence: "MEDIUM",
    reason: "Juice and smoothies are tracked through your sugar instead.",
    match: ["juice", "fruit juice", "orange juice", "fresh juice", "fresh orange juice", "apple juice", "pomegranate juice", "mosambi juice", "vegetable juice", "carrot juice", "smoothie", "fruit smoothie", "green smoothie", "banana smoothie", "smoothie bowl", "acai bowl"],
  },

  // ---- Functional processed -----------------------------------------------
  {
    id: "protein_powders",
    category: "FUNCTIONAL_PROCESSED",
    nova: 4,
    reason: "Ultra-processed, but mostly protein, so it doesn't count.",
    match: [
      "whey", "whey protein", "whey isolate", "casein", "casein protein", "protein powder", "plant protein", "plant protein powder",
      "pea protein", "soy protein", "protein shake", "protein smoothie", "bcaa", "creatine", "collagen",
    ],
  },
  {
    id: "meal_replacements",
    category: "FUNCTIONAL_PROCESSED",
    nova: 4,
    confidence: "MEDIUM",
    reason: "A nutritionally complete meal replacement.",
    match: ["meal replacement", "meal replacement shake", "huel", "soylent", "ensure", "glucerna"],
  },
  {
    id: "soy_and_plant_protein",
    category: "FUNCTIONAL_PROCESSED",
    nova: 3,
    reason: "A protein-rich soy food.",
    match: ["tofu", "tofu scramble", "silken tofu", "tempeh", "soya chunks", "soy chunks", "nutrela", "tau kwa", "seitan", "natto"],
  },
  {
    id: "plant_milks",
    category: "FUNCTIONAL_PROCESSED",
    nova: 4,
    confidence: "MEDIUM",
    reason: "A fortified milk alternative.",
    match: ["soy milk", "soya milk", "unsweetened soy milk", "fortified soy milk", "almond milk", "unsweetened almond milk", "oat milk", "high protein yoghurt", "protein yoghurt", "skyr"],
  },
  {
    id: "wholegrain_products",
    category: "FUNCTIONAL_PROCESSED",
    nova: 4,
    reason: "A wholegrain product with useful fibre.",
    match: [
      "wholegrain bread", "wholegrain toast", "wholewheat bread", "wholewheat toast", "multigrain bread", "multigrain toast", "brown bread",
      "high fibre bread", "rye bread", "ezekiel bread", "wholewheat wrap", "wholegrain wrap", "wholegrain cracker", "crispbread", "ryvita",
      "weetabix", "bran flakes", "shredded wheat", "muesli", "unsweetened muesli", "rice cake",
    ],
  },
  {
    id: "nut_butters",
    category: "FUNCTIONAL_PROCESSED",
    nova: 3,
    confidence: "MEDIUM",
    reason: "Mostly nuts, so it doesn't count.",
    match: ["peanut butter", "unsweetened peanut butter", "natural peanut butter", "almond butter", "nut butter"],
  },
  {
    id: "processed_cheese",
    category: "FUNCTIONAL_PROCESSED",
    nova: 4,
    confidence: "MEDIUM",
    reason: "Processed cheese. Ultra-processed, but eaten for its protein and calcium.",
    match: ["cheese slice", "processed cheese", "cheese spread", "cheese cube", "cheese single"],
  },

  // ---- Discretionary: drinks ----------------------------------------------
  {
    id: "zero_calorie_drinks",
    category: "DISCRETIONARY",
    type: "sugary_beverages",
    nova: 4,
    zeroCalorie: true,
    reason: "A zero-calorie soft drink, so nothing counts.",
    match: [
      "diet coke", "coke zero", "coke zero sugar", "coke light", "diet pepsi", "pepsi max", "pepsi black", "pepsi zero", "sprite zero",
      "fanta zero", "diet soda", "diet cola", "zero sugar soda", "zero sugar cola", "sugar free soda", "sugar free cola", "zero calorie drink",
      "zero calorie soft drink", "zero sugar drink", "sugar free soft drink", "diet soft drink", "red bull sugar free", "sugar free red bull",
      "sugar free energy drink", "zero sugar energy drink", "monster ultra", "diet tonic",
    ],
  },
  {
    id: "sugary_drinks",
    category: "DISCRETIONARY",
    type: "sugary_beverages",
    nova: 4,
    reason: "A sugar-sweetened drink.",
    match: [
      "coke", "cola", "pepsi", "sprite", "fanta", "thums up", "limca", "mountain dew", "7up", "7 up", "mirinda", "dr pepper", "root beer",
      "soft drink", "fizzy drink", "cold drink", "soda", "ginger ale", "ginger beer", "tonic water", "energy drink", "red bull", "monster energy", "sting",
      "sports drink", "gatorade", "powerade", "100 plus", "iced tea", "ice tea", "lemon iced tea", "peach iced tea", "fruit drink",
      "fruit punch", "frooti", "maaza", "appy fizz", "tang", "rooh afza", "ribena", "milo peng", "flavoured milk", "chocolate milk",
      "strawberry milk", "badam milk", "rose milk", "packaged lassi", "hot chocolate", "bandung", "grass jelly drink", "chrysanthemum tea",
      "sweetened soy milk", "yakult", "non alcoholic beer", "slushie", "slush",
    ],
  },
  {
    id: "sweet_cafe_drinks",
    category: "DISCRETIONARY",
    type: "sugary_beverages",
    nova: null,
    confidence: "MEDIUM",
    reason: "A dessert-style drink, mostly sugar.",
    match: [
      "bubble tea", "boba", "boba tea", "pearl milk tea", "milk tea", "taro milk tea", "brown sugar milk tea", "milkshake",
      "chocolate milkshake", "thick shake", "oreo shake", "frappuccino", "frappe", "mocha", "iced mocha", "caramel macchiato", "caramel latte",
      "vanilla latte", "hazelnut latte", "pumpkin spice latte", "affogato", "thai iced tea", "thai tea", "vietnamese iced coffee",
      "vietnamese coffee", "cold coffee with icecream", "dalgona coffee", "falooda", "sharbat", "sherbet", "sugarcane juice", "lemonade",
      "nimbu pani with sugar", "shikanji", "aam panna", "jaljeera", "cendol", "chendol", "thandai",
    ],
  },

  // ---- Discretionary: packaged snacks -------------------------------------
  {
    id: "packaged_snacks",
    category: "DISCRETIONARY",
    type: "packaged_snacks",
    nova: 4,
    reason: "A packaged snack eaten mainly for enjoyment.",
    match: [
      "chips", "potato chips", "crisps", "potato crisps", "lays", "kurkure", "doritos", "nachos", "tortilla chips", "pringles", "cheetos",
      "cheese puffs", "cheese balls", "puffs", "banana chips", "tapioca chips", "prawn crackers", "keropok", "namkeen",
      "mixture", "bombay mix", "bhujia", "aloo bhujia", "sev", "farsan", "chivda", "chiwda", "biscuit", "cream biscuit", "digestive biscuit",
      "marie biscuit", "glucose biscuit", "parle g", "good day", "bourbon biscuit", "hide and seek", "jim jam", "oreo", "oreo biscuit",
      "crackers", "cream crackers", "rusk", "khari", "wafer", "wafers", "caramel popcorn", "cheese popcorn", "butter popcorn", "microwave popcorn",
      "pretzels", "seaweed snack", "pocky", "snack mix", "protein chips", "protein crisps", "veggie straws", "rice crackers", "monaco", "pop tart", "pop tarts",
    ],
  },
  {
    id: "sugary_cereals",
    category: "DISCRETIONARY",
    type: "packaged_snacks",
    nova: 4,
    reason: "A breakfast cereal with a lot of added sugar.",
    match: ["chocos", "froot loops", "frosted flakes", "frosties", "honey loops", "coco pops", "cocoa puffs", "lucky charms", "chocolate cereal", "sugary cereal", "honey stars", "koko krunch"],
  },

  // ---- Discretionary: desserts --------------------------------------------
  {
    id: "indian_sweets",
    category: "DISCRETIONARY",
    type: "desserts_sweets",
    nova: 3,
    reason: "A sweet. Homemade sweets count too.",
    match: [
      "gulab jamun", "jalebi", "rasgulla", "rasmalai", "kaju katli", "kaju barfi", "barfi", "burfi", "besan barfi", "ladoo", "laddu", "besan ladoo",
      "motichoor ladoo", "peda", "halwa", "gajar halwa", "gajar ka halwa", "sooji halwa", "moong dal halwa", "kheer", "payasam", "phirni",
      "seviyan", "rabri", "basundi", "shrikhand", "sandesh", "mishti doi", "mysore pak", "soan papdi", "imarti", "malpua", "ghevar", "modak",
      "puran poli", "chikki", "gajak", "kulfi", "mithai", "indian sweets", "sweets", "milk cake", "kalakand", "petha", "chum chum", "halva",
    ],
  },
  {
    id: "baked_desserts",
    category: "DISCRETIONARY",
    type: "desserts_sweets",
    nova: 4,
    novaHomemade: 3,
    reason: "A dessert. Homemade desserts count too.",
    match: [
      "cake", "chocolate cake", "birthday cake", "carrot cake", "banana cake", "cupcake", "muffin", "blueberry muffin", "brownie",
      "chocolate brownie", "blondie", "cookie", "chocolate chip cookie", "oatmeal cookie", "pastry", "danish", "danish pastry", "croissant", "chocolate croissant",
      "pain au chocolat", "cinnamon roll", "doughnut", "churros", "waffle", "pie", "apple pie", "pumpkin pie", "tart", "egg tart", "tiramisu",
      "cheesecake", "banana bread", "pudding", "sticky toffee pudding", "bread pudding", "crumble", "apple crumble", "eclair", "profiterole",
      "macaron", "scone", "swiss roll", "lava cake", "mug cake", "pavlova", "baklava", "kueh", "kuih", "kuih lapis", "ondeh ondeh", "pandan cake",
      "pineapple tart", "mooncake", "dessert",
    ],
  },
  {
    id: "confectionery",
    category: "DISCRETIONARY",
    type: "desserts_sweets",
    nova: 4,
    reason: "Confectionery.",
    match: [
      "chocolate", "milk chocolate", "dark chocolate", "chocolate bar", "chocolate spread", "nutella", "dairy milk", "kitkat", "kit kat",
      "snickers", "mars bar", "twix", "bounty", "five star", "ferrero rocher", "m and m", "truffle", "fudge", "toffee", "caramel", "candy",
      "gummies", "gummy bears", "lollipop", "marshmallow", "jelly beans", "haribo", "chocolate syrup", "chocolate sauce",
    ],
  },
  {
    id: "frozen_desserts",
    category: "DISCRETIONARY",
    type: "desserts_sweets",
    nova: 4,
    novaHomemade: 3,
    reason: "A frozen dessert.",
    match: ["icecream", "icecream sundae", "sundae", "gelato", "sorbet", "frozen yoghurt", "froyo", "popsicle", "ice lolly", "ice kacang", "ais kacang", "halo halo", "bingsu", "mochi", "mango sticky rice", "mango pudding", "custard", "jelly", "mousse", "chocolate mousse", "panna cotta", "creme brulee"],
  },
  {
    id: "protein_confectionery",
    category: "DISCRETIONARY",
    type: "desserts_sweets",
    nova: 4,
    confidence: "MEDIUM",
    reason: "A sweet with added protein is still mainly a sweet.",
    match: ["protein cookie", "protein brownie", "protein icecream", "protein doughnut", "protein chocolate", "protein wafer", "protein puffs"],
  },
  {
    id: "added_sugar",
    category: "DISCRETIONARY",
    type: "other",
    nova: 2,
    reason: "Added sugar.",
    match: ["sugar", "added sugar", "white sugar", "brown sugar", "jaggery", "gur", "honey", "syrup", "sugar syrup", "maple syrup", "agave", "condensed milk", "jam", "marmalade", "kaya", "caramel sauce", "whipped cream", "gula melaka", "flavoured syrup", "sugar or syrup"],
  },

  // ---- Discretionary: fried snacks ----------------------------------------
  {
    id: "fried_snacks",
    category: "DISCRETIONARY",
    type: "fried_snacks",
    nova: 3,
    reason: "A deep-fried snack.",
    match: [
      "french fries", "fries", "potato fries", "masala fries", "peri peri fries", "cheese fries", "sweet potato fries", "potato wedges", "hash brown", "samosa",
      "pakora", "onion pakora", "paneer pakora", "bread pakora", "bhajiya", "bhajji", "onion bhaji", "kanda bhaji", "mirchi bajji", "bajji",
      "vada pav", "batata vada", "aloo bonda", "bonda", "kachori", "aloo tikki", "cutlet", "onion rings", "mozzarella sticks", "fried spring roll", "spring roll",
      "chakli", "murukku", "mathri", "namak pare", "shakarpara", "curry puff", "goreng pisang", "pisang goreng", "banana fritters", "fritters", "youtiao",
      "fried dough", "jalapeno poppers", "fried snack", "corn fritters", "sabudana vada", "pani puri", "golgappa", "papdi chaat", "samosa chaat",
    ],
  },

  // ---- Discretionary: fast food and industrial meals ----------------------
  {
    id: "fast_food_items",
    category: "DISCRETIONARY",
    type: "fast_food",
    nova: 4,
    confidence: "MEDIUM",
    reason: "A highly processed fast-food item.",
    match: ["big mac", "mcchicken", "mcaloo tikki", "mcspicy", "filet o fish", "whopper", "zinger burger", "zinger", "happy meal", "mcnuggets", "chicken mcnuggets", "kfc chicken", "popcorn chicken", "cheese burst pizza", "stuffed crust pizza", "loaded fries", "chilli cheese fries"],
  },
  {
    id: "industrial_convenience",
    category: "DISCRETIONARY",
    type: "industrial_convenience",
    nova: 4,
    reason: "An industrially made convenience food.",
    match: [
      "instant noodles", "maggi", "maggi noodles", "cup noodles", "instant ramen", "indomie", "yippee noodles", "top ramen", "wai wai",
      "buldak", "samyang", "instant mee", "instant pasta", "instant mac and cheese", "frozen pizza", "frozen pizza base", "industrial pizza base", "hotdog",
      "corn dog", "fish fingers", "fish sticks", "chicken fingers frozen", "frozen dinner",
      "ready meal", "microwave meal", "instant soup", "cheese sauce", "smileys", "pot noodle",
    ],
  },
  {
    id: "reconstituted_meat",
    category: "DISCRETIONARY",
    type: "industrial_convenience",
    nova: 4,
    confidence: "MEDIUM",
    reason: "Industrially processed meat.",
    match: [
      "sausage", "chicken sausage", "industrial sausage", "processed sausage", "pepperoni", "salami", "luncheon meat", "spam", "bologna",
      "frankfurter", "processed meat", "chicken salami", "processed patty", "crab stick", "surimi", "meat floss",
    ],
  },

  // ---- Alcohol ------------------------------------------------------------
  {
    id: "beer_wine",
    category: "DISCRETIONARY",
    type: "alcohol",
    alcohol: true,
    nova: 3,
    reason: "Alcohol.",
    match: ["beer", "draught beer", "craft beer", "lager", "stout", "ale", "kingfisher", "tiger beer", "wine", "red wine", "white wine", "rose wine", "sparkling wine", "champagne", "prosecco", "cider", "sake", "makgeolli", "toddy", "sangria"],
  },
  {
    id: "spirits",
    category: "DISCRETIONARY",
    type: "alcohol",
    alcohol: true,
    nova: 4,
    reason: "Alcohol.",
    match: [
      "whisky", "rum", "vodka", "gin", "gin and tonic", "tequila", "brandy", "cognac", "soju", "cocktail", "mojito", "margarita", "martini",
      "old fashioned", "pina colada", "long island iced tea", "highball", "liqueur", "baileys", "breezer", "feni", "rum and coke", "whisky and coke", "alcohol",
    ],
  },
];

/** Foods made of parts that count differently, where the name settles both.
 * Shares are of the food's calories. */
export const REFERENCE_COMBINATIONS: Array<{ id: string; match: string[]; parts: Array<{ name: string; share: number }> }> = [
  { id: "fish_and_chips", match: ["fish and chips", "fish n chips"], parts: [{ name: "Fried fish", share: 0.5 }, { name: "French fries", share: 0.5 }] },
];

/** Words that say a food was made at home, in a restaurant, by a chain or in
 * a factory. Evidence for ambiguities.ts, not a verdict by itself. */
export const PREPARATION_CUES = {
  homemade: ["homemade", "made at home", "cooked at home", "from scratch", "made it myself", "made it at home", "i made", "we made", "ghar ka", "mom made", "mum made"],
  restaurant: ["local restaurant", "restaurant", "wood fired", "woodfired", "neapolitan", "trattoria", "pizzeria", "hawker", "dhaba", "freshly made", "freshly prepared"],
  packaged: ["frozen", "packet", "packaged", "ready made", "readymade", "ready to eat", "ready to cook", "instant", "store bought", "supermarket", "from a box", "tinned", "canned"],
  fast_food_chain: [
    "fast food", "fast food chain", "dominos", "domino", "pizza hut", "papa johns", "little caesars", "mcdonalds", "mcdonald", "mcd", "burger king",
    "kfc", "wendys", "taco bell", "popeyes", "jollibee", "texas chicken", "five guys", "carls jr", "mos burger", "a and w", "marrybrown", "wow momo",
  ],
} as const;
