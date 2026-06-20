require('dotenv').config({ override: true });
const express = require('express');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;

// Enable CORS and JSON parsing
app.use(cors());
app.use(express.json());

// Serve static files from the 'public' directory
app.use(express.static('public'));

app.post('/generate', async (req, res) => {
  try {
    const { dayType, peopleCount, dietaryRestrictions, budget, ingredientsOnHand } = req.body;

    // Validate inputs
    if (!dayType || !peopleCount || !budget) {
      console.error('Validation failed: Missing required fields');
      return res.status(400).json({ error: true, message: 'Missing required fields' });
    }

    let apiKey = process.env.GEMINI_API_KEY || process.env.ANTHROPIC_API_KEY;
    
    // Check if it's a placeholder, and if so, force read directly from the .env file on disk
    if (!apiKey || apiKey === 'your-actual-api-key-here' || apiKey === 'your-api-key') {
      const fs = require('fs');
      const path = require('path');
      const envPath = path.join(__dirname, '.env');
      if (fs.existsSync(envPath)) {
        const envConfig = require('dotenv').parse(fs.readFileSync(envPath));
        apiKey = envConfig.GEMINI_API_KEY || envConfig.ANTHROPIC_API_KEY;
      }
    }

    if (!apiKey || apiKey === 'mock' || apiKey.includes('your-api-key') || apiKey === 'your-actual-api-key-here') {
      console.warn('API key is not configured or set to mock. Serving realistic mock response.');
      const mockResponse = generateMockCookingPlan({
        dayType,
        peopleCount: Number(peopleCount),
        dietaryRestrictions,
        budget: Number(budget),
        ingredientsOnHand
      });
      return res.json(mockResponse);
    }

    const systemPrompt = `You are an Indian cooking assistant. Given day type, people count, dietary restrictions, budget (in Indian Rupees - ₹), and ingredients on hand, generate a personalized Indian cooking to-do list. Output ONLY valid JSON, no markdown, no extra text:
{
  "meal_plan": {"breakfast":"","lunch":"","dinner":""},
  "grocery_list": {"category":["item1","item2"]},
  "substitutions": [{"original":"","alternative":"","reason":""}],
  "budget": {"estimated_cost":0,"within_budget":true,"notes":""}
}
Meal plan MUST prioritize using the ingredients on hand (e.g. if paneer is on hand, suggest paneer dishes). Only suggest additional ingredients in the grocery list if they are necessary to complete the dishes and are not already on hand. Meal cook times should match day type (fast meals if Busy). Meal plan should consist of common Indian dishes (like poha, upma, paratha, dal tadka, paneer tikka masala, biryani, etc.). Grocery list must exclude ingredients already on hand. Substitutions only for items that are expensive, hard to find, or conflict with restrictions. Budget must flag clearly if estimated cost exceeds the stated budget.`;

    const userData = {
      dayType,
      peopleCount: Number(peopleCount),
      dietaryRestrictions,
      budget: Number(budget),
      ingredientsOnHand
    };

    const isGemini = apiKey.startsWith('AIza') || apiKey.startsWith('AQ.');

    if (isGemini) {
      console.log('Detected Gemini API key. Sending request to Gemini API (gemini-2.5-flash)...');
      try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `${systemPrompt}\n\nInput Data:\n${JSON.stringify(userData)}`
                  }
                ]
              }
            ],
            generationConfig: {
              responseMimeType: 'application/json'
            }
          })
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`Gemini API returned error status: ${response.status}`, errorText);
          return res.status(response.status).json({ error: true, message: `Gemini API error: ${response.status}` });
        }

        const data = await response.json();
        if (!data.candidates || data.candidates.length === 0 || !data.candidates[0].content || !data.candidates[0].content.parts || data.candidates[0].content.parts.length === 0) {
          console.error('Invalid response format from Gemini API:', JSON.stringify(data));
          return res.status(500).json({ error: true, message: 'Invalid Gemini API response structure' });
        }

        let assistantText = data.candidates[0].content.parts[0].text.trim();
        console.log('Received response from Gemini:', assistantText);

        // Strip ```json and ``` code blocks if present
        if (assistantText.startsWith('```')) {
          const jsonStart = assistantText.indexOf('{');
          const jsonEnd = assistantText.lastIndexOf('}');
          if (jsonStart !== -1 && jsonEnd !== -1) {
            assistantText = assistantText.substring(jsonStart, jsonEnd + 1);
          }
        }

        try {
          const parsedData = JSON.parse(assistantText);
          return res.json(parsedData);
        } catch (parseError) {
          console.error('Failed to parse Gemini response as JSON:', assistantText, parseError);
          return res.json({ error: true });
        }
      } catch (geminiErr) {
        console.error('Error calling Gemini API:', geminiErr);
        return res.status(500).json({ error: true, message: `Gemini API invocation failed: ${geminiErr.message}` });
      }
    }

    const requestBody = {
      model: 'claude-sonnet-4-6',
      max_tokens: 1000,
      system: systemPrompt,
      messages: [
        {
          role: 'user',
          content: JSON.stringify(userData)
        }
      ]
    };

    console.log('Sending request to Anthropic API...');
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`Anthropic API returned error status: ${response.status}`, errorText);
      let customMessage = `Anthropic API error: ${response.status}`;
      if (response.status === 401) {
        customMessage = "Authentication failed (401). The Anthropic API Key in your .env file is invalid. Anthropic keys must start with 'sk-ant-'.";
      } else if (response.status === 400) {
        customMessage = "Bad request (400) sent to Anthropic. Please check standard parameter structures.";
      }
      return res.status(response.status).json({ error: true, message: customMessage });
    }

    const data = await response.json();
    if (!data.content || data.content.length === 0 || !data.content[0].text) {
      console.error('Invalid response format from Anthropic API:', JSON.stringify(data));
      return res.status(500).json({ error: true, message: 'Invalid API response structure' });
    }

    let assistantText = data.content[0].text.trim();
    console.log('Received raw response text from Anthropic:', assistantText);

    // Strip ```json and ``` code blocks if present
    if (assistantText.startsWith('```')) {
      // Find start index of JSON
      const jsonStart = assistantText.indexOf('{');
      const jsonEnd = assistantText.lastIndexOf('}');
      if (jsonStart !== -1 && jsonEnd !== -1) {
        assistantText = assistantText.substring(jsonStart, jsonEnd + 1);
      }
    }

    try {
      const parsedData = JSON.parse(assistantText);
      return res.json(parsedData);
    } catch (parseError) {
      console.error('Failed to parse AI response as JSON. Raw response:', assistantText, parseError);
      return res.json({ error: true });
    }

  } catch (error) {
    console.error('Error generating cooking plan:', error);
    return res.status(500).json({ error: true });
  }
});

function generateMockCookingPlan(userData) {
  const { dayType, peopleCount, dietaryRestrictions, budget, ingredientsOnHand } = userData;
  
  const isVegan = dietaryRestrictions.includes('Vegan');
  const isVeg = dietaryRestrictions.includes('Vegetarian') || isVegan;
  const isGF = dietaryRestrictions.includes('Gluten-Free');
  const isDF = dietaryRestrictions.includes('Dairy-Free') || isVegan;

  const onHandLower = (ingredientsOnHand || '').toLowerCase();
  
  // Detect ingredients on hand
  const hasPaneer = onHandLower.includes('paneer');
  const hasEgg = onHandLower.includes('egg') || onHandLower.includes('anda');
  const hasPotato = onHandLower.includes('potato') || onHandLower.includes('aloo');
  const hasChicken = onHandLower.includes('chicken');
  const hasRice = onHandLower.includes('rice') || onHandLower.includes('chawal');

  let breakfast = "Poha";
  let lunch = "Dal Khichdi";
  let dinner = "Roti with Sabzi";

  let breakfastTime = "15 mins";
  let lunchTime = "20 mins";
  let dinnerTime = "25 mins";

  // Customize recipes using ingredients on hand first
  if (hasPaneer) {
    breakfast = isVegan ? "Scrambled Tofu Bhurji" : "Paneer Bhurji with Roti";
    lunch = "Paneer Tikka Roll";
    dinner = isVegan ? "Tofu Kadai with Rice" : "Paneer Butter Masala with Naan/Roti";
    breakfastTime = "15 mins";
    lunchTime = "20 mins";
    dinnerTime = "30 mins";
  } else if (hasEgg) {
    breakfast = "Masala Omelette with Toast";
    lunch = "Egg Bhurji with Chapati";
    dinner = "Dhaba Style Egg Curry with Basmati Rice";
    breakfastTime = "10 mins";
    lunchTime = "15 mins";
    dinnerTime = "25 mins";
  } else if (hasPotato) {
    breakfast = "Aloo Paratha with Pickle";
    lunch = "Aloo Gobbi Sabzi with Roti";
    dinner = "Dum Aloo with Basmati Rice";
    breakfastTime = "25 mins";
    lunchTime = "20 mins";
    dinnerTime = "35 mins";
  } else if (hasChicken) {
    breakfast = "Chicken Keema Paratha";
    lunch = "Chicken Kathi Roll";
    dinner = "Chicken Biryani with Raita";
    breakfastTime = "20 mins";
    lunchTime = "25 mins";
    dinnerTime = "45 mins";
  } else {
    // Default fallback recipes
    if (dayType === 'Busy') {
      breakfast = "Kanda Poha with roasted peanuts";
      lunch = "Moong Dal Khichdi";
      dinner = "Aloo Jeera with Chapati";
      breakfastTime = "10 mins";
      lunchTime = "15 mins";
      dinnerTime = "15 mins";
    } else if (dayType === 'Moderate') {
      breakfast = "Suji Upma with green peas";
      lunch = "Veg Pulao with Curd";
      dinner = "Dal Tadka with Basmati Rice";
      breakfastTime = "15 mins";
      lunchTime = "25 mins";
      dinnerTime = "30 mins";
    } else {
      breakfast = "Aloo Paratha with fresh curd";
      lunch = "Chole Bhature";
      dinner = "Paneer Butter Masala with Butter Naan";
      breakfastTime = "30 mins";
      lunchTime = "45 mins";
      dinnerTime = "50 mins";
    }
  }

  // Adjust for Gluten-Free
  if (isGF) {
    breakfast += " (Gluten-Free)";
    lunch += " (Gluten-Free)";
    dinner += " (Gluten-Free)";
    if (breakfast.includes("Roti") || breakfast.includes("Toast") || breakfast.includes("Paratha")) {
      breakfast = breakfast.replace(/Roti|Toast|Paratha/g, "Gluten-Free flatbread");
    }
    if (lunch.includes("Roti") || lunch.includes("Roll") || lunch.includes("Bhature")) {
      lunch = lunch.replace(/Roti|Roll|Bhature/g, "Rice or Gluten-Free Flatbread");
    }
    if (dinner.includes("Naan") || dinner.includes("Roti") || dinner.includes("Bhature")) {
      dinner = dinner.replace(/Naan|Roti|Bhature/g, "Gluten-Free flatbread");
    }
  }

  // Construct grocery list ensuring items already on hand are excluded
  const fullGroceryList = {
    "Spices & Herbs": ["Turmeric powder", "Garam Masala", "Cumin seeds", "Curry leaves", "Mustard seeds"],
    "Grains & Pantry": ["Basmati Rice", "Atta (Wheat flour)", "Chole (Chickpeas)"],
    "Fresh Produce": ["Onions", "Tomatoes", "Coriander leaves"],
    "Protein & Dairy": isVegan ? ["Tofu", "Coconut milk"] : ["Paneer", "Fresh Curd", "Chicken / Mutton"]
  };

  // Exclude ingredients on hand from grocery list
  const cleanGroceryList = {};
  for (const category in fullGroceryList) {
    const items = fullGroceryList[category].filter(item => {
      const itemLower = item.toLowerCase();
      // Check if any of the items on hand matches (as a substring or exact) the grocery list item
      const isAlreadyOnHand = onHandLower.split(',').map(s => s.trim()).some(onHandItem => {
        if (!onHandItem) return false;
        const onHandItemLower = onHandItem.toLowerCase();
        return itemLower.includes(onHandItemLower) || onHandItemLower.includes(itemLower);
      });
      return !isAlreadyOnHand;
    });
    if (items.length > 0) {
      cleanGroceryList[category] = items;
    }
  }

  const estimatedCost = Math.round((budget * 0.4 + peopleCount * 50) * 100) / 100;
  const withinBudget = estimatedCost <= budget;

  const responseJson = {
    meal_plan: {
      breakfast: `${breakfast} (Cook time: ${breakfastTime})`,
      lunch: `${lunch} (Cook time: ${lunchTime})`,
      dinner: `${dinner} (Cook time: ${dinnerTime})`
    },
    grocery_list: cleanGroceryList,
    substitutions: [
      {
        original: isVegan ? "Ghee" : "Kashmiri Chilli",
        alternative: isVegan ? "Mustard oil" : "Regular Paprika",
        reason: isVegan ? "To adhere to Vegan dietary restriction." : "A milder, cheaper, and more readily available substitute."
      }
    ],
    budget: {
      estimated_cost: estimatedCost,
      within_budget: withinBudget,
      notes: withinBudget 
        ? `Estimated cost of ₹${estimatedCost} fits nicely within your ₹${budget} budget for ${peopleCount} people.`
        : `Warning: Ingredients for ${peopleCount} people total ₹${estimatedCost}, which exceeds your ₹${budget} limit.`
    }
  };

  return responseJson;
}

app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});
