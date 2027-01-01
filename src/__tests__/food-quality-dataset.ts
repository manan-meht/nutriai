// Foods the Tistra Food Quality Framework must keep classifying the same
// way: Indian, Southeast Asian, Western and fitness foods, ambiguous ones
// and mixed meals. Calories are only there so shares can be checked.
//
// counts: "none" nothing counts, "all" everything does, "part" some of it,
// "unknown" it can't be told from the name and must not be guessed.

export interface DatasetFood {
  name: string;
  counts: "none" | "all" | "part" | "unknown";
  /** Expected category of the whole food, when it is a single one. */
  category?: string;
  nova?: 1 | 2 | 3 | 4 | null;
  /** What the person wrote with it. */
  said?: string;
  kcal?: number;
  proteinG?: number;
}

const none = (category: string, names: string[], nova?: 1 | 2 | 3 | 4 | null): DatasetFood[] => names.map((name) => ({ name, counts: "none", category, nova }));
const all = (names: string[], nova?: 1 | 2 | 3 | 4 | null): DatasetFood[] => names.map((name) => ({ name, counts: "all", category: "DISCRETIONARY", nova }));

export const INDIAN: DatasetFood[] = [
  ...none("TRADITIONAL_PREPARATION", ["Dal and rice", "Roti", "2 Chapatis", "Aloo paratha", "Masala dosa", "Idli (3 pcs)", "Idlis with sambar", "Poha", "Upma", "Rajma chawal", "Chole bhature", "Pav bhaji", "Paneer butter masala", "Palak paneer", "Chicken curry", "Butter chicken", "Chicken biryani", "Vegetable pulao", "Curd rice", "Medu vada", "Dhokla", "Khichdi", "Tandoori chicken", "Veg thali", "Bhindi sabzi"]),
  ...none("WHOLE_FOOD", ["Curd", "Moong sprouts", "Roasted chana", "Makhana", "Buttermilk", "Guava"], 1),
  ...none("TRADITIONAL_PREPARATION", ["Ghee", "Mustard oil"], 2),
  ...all(["Gulab jamun", "Jalebi", "Rasgulla", "Kaju katli", "Besan ladoo", "Gajar ka halwa", "Kheer", "Homemade gulab jamun", "Shrikhand"], 3),
  ...all(["Samosa", "Samosas (2)", "Onion pakora", "Pakoda", "Vada pav", "Aloo tikki", "Kachori"], 3),
  ...all(["Kurkure", "Aloo bhujia", "Haldiram's namkeen", "Parle-G", "Cream biscuits", "Marie biscuit", "Maggi", "Maggi masala noodles", "Instant noodles", "Thums Up"], 4),
  ...all(["Sugarcane juice"]),
];

export const SOUTHEAST_ASIAN: DatasetFood[] = [
  ...none("TRADITIONAL_PREPARATION", ["Nasi lemak", "Nasi goreng", "Hainanese chicken rice", "Char kway teow", "Laksa", "Beef rendang", "Chicken satay", "Thai green curry", "Pad Thai", "Tom yum soup", "Pho", "Banh mi", "Gado gado", "Yong tau foo", "Sliced fish soup", "Chicken momos", "Dim sum", "Kimchi fried rice", "Salmon sushi", "Steamed dumplings"]),
  ...none("FUNCTIONAL_PROCESSED", ["Tofu", "Tempeh"]),
  ...none("WHOLE_FOOD", ["Kopi O Kosong", "Durian", "Dragon fruit"], 1),
  ...all(["Bubble tea", "Brown sugar milk tea", "Thai iced tea", "Cendol", "Kueh lapis", "Egg tart", "Mooncake", "Curry puff", "Goreng pisang", "Prawn crackers", "Indomie"]),
];

export const WESTERN: DatasetFood[] = [
  ...none("WHOLE_FOOD", ["Apple", "Scrambled egg whites", "Grilled chicken breast", "Green salad", "Avocado", "Almonds", "Walnuts", "Plain yoghurt", "Oats", "Baked sweet potato", "Espresso", "Unsweetened frozen fruit"], 1),
  ...none("TRADITIONAL_PREPARATION", ["Spaghetti bolognese", "Homemade pasta", "Sourdough bread", "Hummus", "Cheddar cheese", "Omelette", "Chicken soup", "Beef stew", "Caesar salad", "Wood-fired pizza", "Traditional Margherita pizza", "Homemade burger", "Chicken sandwich"]),
  ...none("TRADITIONAL_PREPARATION", ["Olive oil", "Butter"], 2),
  ...all(["Coca-Cola", "Pepsi", "Red Bull", "Potato chips", "Doritos", "Cheese puffs", "Oreo", "Milk chocolate", "Snickers", "Ice cream", "Doughnut", "Glazed donut", "Industrial hot dog", "Frozen pizza", "Nutella"], 4),
  ...all(["Chocolate cake", "Brownie", "Chocolate chip cookies", "Apple pie", "Croissant"], 4),
  ...all(["Homemade chocolate cake", "Homemade brownies", "Homemade ice cream"], 3),
  ...all(["French fries", "Onion rings"], 3),
  ...all(["Beer", "Red wine"], 3),
  ...all(["Whisky", "Gin and tonic"], 4),
  ...all(["Chicken nuggets", "Domino's cheese burst pizza", "McDonald's cheeseburger", "KFC fried chicken"], 4),
];

export const FITNESS: DatasetFood[] = [
  ...none("FUNCTIONAL_PROCESSED", ["Whey protein", "Chocolate whey protein shake", "Casein protein", "Plant protein powder", "Unsweetened soy milk", "Wholegrain bread", "Multigrain toast", "High protein yoghurt"], 4),
  ...none("FUNCTIONAL_PROCESSED", ["Unsweetened peanut butter"]),
  ...none("WHOLE_FOOD", ["Greek yoghurt", "Boiled eggs", "Brown rice", "Overnight oats", "Chia seeds"], 1),
  ...all(["Protein cookie", "Protein brownie", "Protein ice cream"], 4),
  { name: "Protein bar", counts: "none", category: "FUNCTIONAL_PROCESSED", kcal: 200, proteinG: 20 },
  { name: "Granola bar", counts: "all", category: "DISCRETIONARY", kcal: 190, proteinG: 3 },
];

/** Zero-calorie drinks: discretionary in kind, nothing in calories. */
export const ZERO_CALORIE: DatasetFood[] = ["Diet Coke", "Coke Zero", "Coca-Cola Zero Sugar", "Pepsi Max", "Sprite Zero", "Sugar-free Red Bull", "Diet soda"].map((name) => ({ name, counts: "none", category: "DISCRETIONARY", kcal: 3 }));

export const AMBIGUOUS: DatasetFood[] = [
  { name: "Pizza", counts: "unknown" },
  { name: "Cheese pizza", counts: "unknown" },
  { name: "Burger", counts: "unknown" },
  { name: "Chicken burger", counts: "unknown" },
  { name: "Noodles", counts: "unknown" },
  { name: "Ramen", counts: "unknown" },
  { name: "Fried chicken", counts: "unknown" },
  { name: "Protein bar", counts: "unknown" },
  { name: "Something nobody has heard of", counts: "unknown" },
  { name: "Pizza", counts: "none", said: "homemade pizza with fresh dough" },
  { name: "Pizza", counts: "all", said: "got a pizza from Domino's" },
  { name: "Noodles", counts: "all", said: "instant noodles for a late dinner" },
  { name: "Burger", counts: "none", said: "made it at home" },
  { name: "Burger", counts: "all", said: "Burger King on the way home" },
  { name: "Flavoured yoghurt", counts: "part" },
  { name: "Strawberry yoghurt", counts: "part" },
  { name: "Mango lassi", counts: "part" },
  { name: "Salted lassi", counts: "none" },
  { name: "Masala chai with sugar", counts: "part" },
  { name: "Green tea", counts: "none" },
  { name: "Black coffee", counts: "none" },
  { name: "Caramel latte", counts: "all" },
];

export const MIXED: DatasetFood[] = [
  { name: "Homemade pepperoni pizza", counts: "part" },
  { name: "Burger and fries", counts: "part", said: "homemade burger" },
  { name: "Fish and chips", counts: "part" },
  { name: "Toast with jam", counts: "part" },
  { name: "Pancakes with maple syrup", counts: "part" },
  { name: "Oats with honey", counts: "part" },
  { name: "Mac and cheese", counts: "none" },
  { name: "Rice and beans", counts: "none" },
  { name: "Paneer curry with butter naan", counts: "none" },
  { name: "Coffee with sugar", counts: "part" },
];

export const DATASET: DatasetFood[] = [...INDIAN, ...SOUTHEAST_ASIAN, ...WESTERN, ...FITNESS, ...ZERO_CALORIE, ...AMBIGUOUS, ...MIXED];
