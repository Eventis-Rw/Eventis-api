import { PrismaClient } from "@prisma/client";

/**
 * Opt-in starter data for the Live coins/gifts catalog — never run
 * automatically. An empty catalog is a valid state (the mobile app shows
 * "No coin packages/gifts available yet"); run this only if you want
 * realistic starting rows to edit in the admin dashboard instead of typing
 * every package/gift by hand.
 *
 * Pricing notes (read before running):
 * - Package coin amounts mirror TikTok's own real-money coin-purchase tiers
 *   (70 / 350 / 700 / 1,400 / 3,500 / 7,000 coins), since that's the gifting
 *   model this catalog is modeled on.
 * - priceMinor uses an illustrative ~18.6 RWF-per-coin rate (no official
 *   source gives TikTok's own RWF pricing — tune these in the admin
 *   dashboard once you have a real exchange-rate/margin target).
 * - Gift names are real, generic, evergreen TikTok gift names (sourced from
 *   a public gift-name reference site) reused for naming familiarity, split
 *   across the same four cost bands that reference site filters by (Under
 *   10 / 10-99 / 100-999 / 1k+ coins). Their coinCost values are illustrative
 *   starting points, NOT verified real TikTok prices — adjust freely in the
 *   dashboard. Deliberately excluded: the TikTok brand name itself, names
 *   tied to a specific creator/meme/dated event (not evergreen), and names
 *   in non-Latin scripts (regional campaign gifts, not meaningfully portable
 *   here). Icons are plain emoji, not TikTok's artwork (that's proprietary)
 *   — swap in uploaded icons from the admin dashboard if you want custom art.
 *
 * Safe to re-run: skips any gift/package whose name already exists, so it
 * won't create duplicates no matter how many times you run it.
 */

const packages = [
  { name: "70 Coins", coins: 70, priceMinor: 1_300n, badge: null },
  { name: "350 Coins", coins: 350, priceMinor: 6_500n, badge: null },
  { name: "700 Coins", coins: 700, priceMinor: 13_000n, badge: "Popular" },
  { name: "1,400 Coins", coins: 1_400, priceMinor: 26_000n, badge: "Best value" },
  { name: "3,500 Coins", coins: 3_500, priceMinor: 65_000n, badge: null },
  { name: "7,000 Coins", coins: 7_000, priceMinor: 130_000n, badge: "Most coins" },
];

const gifts = [
  // Under 10 coins
  { name: "Rose", emoji: "🌹", coinCost: 1 },
  { name: "GG", emoji: "👍", coinCost: 1 },
  { name: "Heart Me", emoji: "❤️", coinCost: 1 },
  { name: "Love you", emoji: "💌", coinCost: 1 },
  { name: "Thumbs Up", emoji: "👍", coinCost: 1 },
  { name: "Heart", emoji: "💗", coinCost: 1 },
  { name: "Pink Heart", emoji: "💕", coinCost: 1 },
  { name: "Blow a Kiss", emoji: "😘", coinCost: 1 },
  { name: "Fist Bump", emoji: "👊", coinCost: 1 },
  { name: "Clap Clap", emoji: "👏", coinCost: 1 },
  { name: "Good Job", emoji: "👌", coinCost: 1 },
  { name: "Okay", emoji: "🆗", coinCost: 1 },
  { name: "LOL", emoji: "😂", coinCost: 1 },
  { name: "Hello", emoji: "👋", coinCost: 1 },
  { name: "Miss You", emoji: "🥺", coinCost: 1 },
  { name: "Congratulations", emoji: "🎉", coinCost: 5 },
  { name: "Support", emoji: "🙌", coinCost: 5 },
  { name: "Sunglasses", emoji: "😎", coinCost: 5 },
  { name: "Ice Cream Cone", emoji: "🍦", coinCost: 5 },
  { name: "Cake Slice", emoji: "🍰", coinCost: 5 },
  { name: "Candy Cane", emoji: "🍬", coinCost: 9 },
  { name: "Confetti", emoji: "🎊", coinCost: 9 },
  { name: "Balloons", emoji: "🎈", coinCost: 9 },

  // 10-99 coins
  { name: "Pop", emoji: "🎈", coinCost: 10 },
  { name: "Flowers", emoji: "💐", coinCost: 10 },
  { name: "Bouquet", emoji: "💐", coinCost: 15 },
  { name: "Candle", emoji: "🕯️", coinCost: 15 },
  { name: "Fairy Wings", emoji: "🧚", coinCost: 19 },
  { name: "Tulip", emoji: "🌷", coinCost: 19 },
  { name: "Starfish", emoji: "⭐", coinCost: 19 },
  { name: "Butterfly", emoji: "🦋", coinCost: 25 },
  { name: "Ladybug", emoji: "🐞", coinCost: 25 },
  { name: "Fire", emoji: "🔥", coinCost: 29 },
  { name: "Rainbow", emoji: "🌈", coinCost: 29 },
  { name: "Bubble Tea", emoji: "🧋", coinCost: 29 },
  { name: "Doughnut", emoji: "🍩", coinCost: 29 },
  { name: "Sushi Set", emoji: "🍣", coinCost: 39 },
  { name: "Guitar", emoji: "🎸", coinCost: 39 },
  { name: "Headphones", emoji: "🎧", coinCost: 39 },
  { name: "Basketball", emoji: "🏀", coinCost: 49 },
  { name: "Coffee", emoji: "☕", coinCost: 49 },
  { name: "Soccer Ball", emoji: "⚽", coinCost: 49 },
  { name: "Dolphin", emoji: "🐬", coinCost: 59 },
  { name: "Capybara", emoji: "🦫", coinCost: 59 },
  { name: "Corgi", emoji: "🐕", coinCost: 59 },
  { name: "Shiba Inu", emoji: "🐕", coinCost: 69 },
  { name: "Cute Bunny", emoji: "🐰", coinCost: 69 },
  { name: "Baby Hippo", emoji: "🦛", coinCost: 79 },
  { name: "Rocket", emoji: "🚀", coinCost: 89 },
  { name: "White Rose", emoji: "🤍", coinCost: 99 },
  { name: "Birthday Cake", emoji: "🎂", coinCost: 99 },

  // 100-999 coins
  { name: "Football", emoji: "⚽", coinCost: 149 },
  { name: "Gaming Console", emoji: "🎮", coinCost: 149 },
  { name: "Game Controller", emoji: "🎮", coinCost: 169 },
  { name: "Gold Medal", emoji: "🥇", coinCost: 179 },
  { name: "Music Album", emoji: "💿", coinCost: 199 },
  { name: "Rock Star", emoji: "🎤", coinCost: 199 },
  { name: "Gold Necklace", emoji: "📿", coinCost: 249 },
  { name: "Treasure Clover", emoji: "🍀", coinCost: 299 },
  { name: "Shield", emoji: "🛡️", coinCost: 299 },
  { name: "Boxing Gloves", emoji: "🥊", coinCost: 349 },
  { name: "Scooter", emoji: "🛴", coinCost: 399 },
  { name: "Crossette Firework", emoji: "🎆", coinCost: 449 },
  { name: "Magic Genie", emoji: "🧞", coinCost: 499 },
  { name: "Golden Palm Tree", emoji: "🌴", coinCost: 549 },
  { name: "Victory Sign", emoji: "✌️", coinCost: 599 },
  { name: "United Heart", emoji: "💞", coinCost: 649 },
  { name: "League Ball", emoji: "🏆", coinCost: 699 },
  { name: "Record Breaker", emoji: "📀", coinCost: 749 },
  { name: "Crown", emoji: "👑", coinCost: 799 },
  { name: "Golden Crown", emoji: "👑", coinCost: 899 },
  { name: "Diamond Heart Necklace", emoji: "💎", coinCost: 949 },
  { name: "Guardian Wings", emoji: "🪽", coinCost: 999 },

  // 1k+ coins
  { name: "Night Star", emoji: "🌠", coinCost: 1_499 },
  { name: "Twinkling Star", emoji: "✨", coinCost: 1_499 },
  { name: "Lucky Star", emoji: "🌟", coinCost: 1_999 },
  { name: "Power of Diamond", emoji: "💎", coinCost: 1_999 },
  { name: "Rock the Stage", emoji: "🎸", coinCost: 2_499 },
  { name: "Hall of Stars", emoji: "🏛️", coinCost: 2_999 },
  { name: "Gate to Treasure", emoji: "🚪", coinCost: 3_499 },
  { name: "Song of Harvest", emoji: "🎵", coinCost: 3_999 },
  { name: "Pyramid Blitz", emoji: "🔺", coinCost: 4_999 },
  { name: "LIVE Island", emoji: "🏝️", coinCost: 5_999 },
  { name: "LIVE Star", emoji: "🌠", coinCost: 7_999 },
  { name: "Legend Crown", emoji: "👑", coinCost: 8_999 },
  { name: "Drama Queen", emoji: "👑", coinCost: 9_999 },
  { name: "LIVE FEST", emoji: "🎆", coinCost: 19_999 },

  // Under 10 coins (more)
  { name: "My First Rose", emoji: "🌹", coinCost: 1 },
  { name: "Wink Wink", emoji: "😉", coinCost: 1 },
  { name: "Glow Stick", emoji: "🪄", coinCost: 3 },
  { name: "Freestyle", emoji: "🕺", coinCost: 3 },
  { name: "Maple Leaf", emoji: "🍁", coinCost: 3 },
  { name: "White Dove", emoji: "🕊️", coinCost: 5 },
  { name: "Cool", emoji: "😎", coinCost: 5 },
  { name: "Orange Juice", emoji: "🧃", coinCost: 5 },
  { name: "Coconut", emoji: "🥥", coinCost: 7 },
  { name: "Pumpkin", emoji: "🎃", coinCost: 7 },
  { name: "Squirrel", emoji: "🐿️", coinCost: 9 },
  { name: "Star", emoji: "🌟", coinCost: 9 },

  // 10-99 coins (more)
  { name: "Lightning Bolt", emoji: "⚡", coinCost: 15 },
  { name: "Green Paw", emoji: "🐾", coinCost: 15 },
  { name: "Happy Twinkle", emoji: "✨", coinCost: 19 },
  { name: "Club Cheers", emoji: "🥂", coinCost: 19 },
  { name: "You're Awesome", emoji: "🤩", coinCost: 25 },
  { name: "Give It All", emoji: "💪", coinCost: 25 },
  { name: "Heart Puff", emoji: "💗", coinCost: 29 },
  { name: "Slay", emoji: "💅", coinCost: 29 },
  { name: "Morning Bloom", emoji: "🌸", coinCost: 35 },
  { name: "Music Play", emoji: "🎵", coinCost: 35 },
  { name: "Thunder Hammer", emoji: "🔨", coinCost: 39 },
  { name: "Clapperboard", emoji: "🎬", coinCost: 45 },
  { name: "Music Mic", emoji: "🎤", coinCost: 49 },
  { name: "Chequered Flag", emoji: "🏁", coinCost: 55 },
  { name: "Love Letter", emoji: "💌", coinCost: 59 },
  { name: "Love Potion", emoji: "🧪", coinCost: 65 },
  { name: "Baseball", emoji: "⚾", coinCost: 69 },
  { name: "Nice to Meet You", emoji: "🤝", coinCost: 79 },

  // 100-999 coins (more)
  { name: "Fan", emoji: "🪭", coinCost: 109 },
  { name: "Santa Heart", emoji: "🎅", coinCost: 119 },
  { name: "Charge Me Up", emoji: "🔋", coinCost: 129 },
  { name: "Football Love", emoji: "❤️", coinCost: 139 },
  { name: "Tennis Love", emoji: "🎾", coinCost: 149 },
  { name: "Cycling Is Life", emoji: "🚴", coinCost: 169 },
  { name: "Fest Pop", emoji: "🎊", coinCost: 189 },
  { name: "I'm Ready!", emoji: "💥", coinCost: 199 },
  { name: "Creator's Cap", emoji: "🧢", coinCost: 229 },
  { name: "Community Gift", emoji: "🎁", coinCost: 259 },
  { name: "Go Popular", emoji: "📈", coinCost: 289 },
  { name: "GOAT", emoji: "🐐", coinCost: 319 },
  { name: "LIVE", emoji: "🔴", coinCost: 349 },
  { name: "Windvane", emoji: "🌬️", coinCost: 379 },
  { name: "Power Veil", emoji: "🧣", coinCost: 419 },
  { name: "Ivory Grace", emoji: "🤍", coinCost: 459 },
  { name: "Palm of Protection", emoji: "🌴", coinCost: 499 },
  { name: "Mic Smile", emoji: "🎙️", coinCost: 549 },
  { name: "Dinosaur Footprint", emoji: "🦶", coinCost: 599 },
  { name: "Match Star", emoji: "⭐", coinCost: 649 },
  { name: "Hearty Talk", emoji: "💬", coinCost: 699 },
  { name: "Shining Starlight", emoji: "✨", coinCost: 749 },
  { name: "Super Popular", emoji: "📣", coinCost: 799 },
  { name: "Applause", emoji: "👏", coinCost: 849 },
  { name: "Friendship Necklace", emoji: "📿", coinCost: 899 },
  { name: "Journey Pass", emoji: "🎫", coinCost: 949 },

  // 1,000-2,999 coins
  { name: "I Like What I See", emoji: "😍", coinCost: 1_099 },
  { name: "Courage Potion", emoji: "🧪", coinCost: 1_199 },
  { name: "LIVE Ranking Ticket", emoji: "🎟️", coinCost: 1_299 },
  { name: "Style Me Up", emoji: "💃", coinCost: 1_399 },
  { name: "Magic Feather", emoji: "🪶", coinCost: 1_499 },
  { name: "Curious Twinkle", emoji: "✨", coinCost: 1_599 },
  { name: "Heart Gaze", emoji: "👀", coinCost: 1_699 },
  { name: "Gold Boxing Gloves", emoji: "🥊", coinCost: 1_799 },
  { name: "Golden Chain", emoji: "⛓️", coinCost: 1_899 },
  { name: "ASMR Time", emoji: "🎧", coinCost: 1_999 },
  { name: "Whistle", emoji: "📯", coinCost: 2_199 },
  { name: "You're the Best!", emoji: "🏅", coinCost: 2_399 },
  { name: "Good Day", emoji: "☀️", coinCost: 2_599 },
  { name: "Lucky Pig", emoji: "🐷", coinCost: 2_799 },
  { name: "Drip Brewing", emoji: "☕", coinCost: 2_999 },

  // 3,000+ coins
  { name: "Watermelon", emoji: "🍉", coinCost: 3_499 },
  { name: "Backpack", emoji: "🎒", coinCost: 3_999 },
  { name: "Perfume", emoji: "🌸", coinCost: 4_499 },
  { name: "Mind Blown", emoji: "🤯", coinCost: 4_999 },
];

const prisma = new PrismaClient();
try {
  let createdPackages = 0;
  for (const [index, p] of packages.entries()) {
    const existing = await prisma.liveCoinPackage.findFirst({ where: { name: p.name } });
    if (existing) continue;
    await prisma.liveCoinPackage.create({
      data: {
        name: p.name,
        coins: p.coins,
        priceMinor: p.priceMinor,
        currency: "RWF",
        badge: p.badge,
        sortOrder: index,
      },
    });
    createdPackages++;
  }
  let createdGifts = 0;
  for (const [index, g] of gifts.entries()) {
    const existing = await prisma.liveGift.findFirst({ where: { name: g.name } });
    if (existing) continue;
    await prisma.liveGift.create({
      data: {
        name: g.name,
        emoji: g.emoji,
        coinCost: g.coinCost,
        sortOrder: index,
      },
    });
    createdGifts++;
  }
  console.warn(
    `Seeded ${createdPackages} new coin packages and ${createdGifts} new gifts (skipped any already present by name). Review and tune pricing in the admin dashboard — these are illustrative starting values.`,
  );
} finally {
  await prisma.$disconnect();
}
