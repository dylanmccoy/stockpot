/** The words a drawing can use, as in recipe_pictures.py. A test compares the lists. */
export const DISH_TYPES = [
  ...["soup", "stew", "curry", "stir_fry", "salad", "pasta", "noodles"],
  ...["rice", "bowl", "plate", "roast", "casserole", "skewers", "sandwich"],
  ...["burger", "taco", "wrap", "pizza", "dumplings", "eggs", "vegetables"],
  ...["pie", "bread", "flatbread", "pancakes", "muffins", "cake", "cookies"],
  ...["bars", "pudding", "ice_cream", "porridge", "dip", "sauce", "jar"],
  "drink",
];

export const FOOD_COLORS = [
  ...["white", "cream", "yellow", "golden", "orange", "red", "pink"],
  ...["purple", "green", "brown", "dark_brown", "black"],
];

export const INGREDIENTS = [
  ...["beef", "pork", "chicken", "bacon", "sausage", "fish", "salmon"],
  ...["shrimp", "shellfish", "tofu", "egg", "tomato", "onion", "scallion"],
  ...["garlic", "carrot", "potato", "sweet_potato", "squash", "beet"],
  ...["bell_pepper", "chili", "cucumber", "zucchini", "eggplant", "broccoli"],
  ...["cauliflower", "cabbage", "leafy_greens", "asparagus", "celery"],
  ...["radish", "mushroom", "corn", "peas", "green_beans", "beans"],
  ...["chickpeas", "lentils", "avocado", "olives", "rice", "pasta", "noodles"],
  ...["bread", "cheese", "cream", "butter", "apple", "banana", "orange"],
  ...["lemon", "lime", "strawberry", "blueberry", "raspberry", "cherry"],
  ...["peach", "pear", "pineapple", "mango", "grapes", "coconut", "raisins"],
  ...["herbs", "seeds", "nuts", "chocolate", "syrup"],
];

/** What a recipe's picture says, as the server sends it. */
export type DishWords = {
  dish_type: string;
  color: string;
  ingredients: readonly string[];
};
