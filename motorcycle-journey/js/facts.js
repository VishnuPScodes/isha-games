// ===== SECTION: JOURNEY FACTS (data) =====
// Save Soil journey facts shown on the roadside soil markers (factmarkers.js), the fact cards (factcard.js) and,
// later, the Journey Journal, stop cards, sea cards and ending (see journal.js for the API).
//
// GENERATED from content/journey-facts.md by a small extraction script: only facts marked confidence "high" are
// here (every medium / ⚠ fact and every quote is left out). Text is the card text from that file, unchanged.
// Left out as duplicates (high facts that repeat another one):
//   gm01 (duplicate of ov01), gm02 (duplicate of nl01), gm08 (covered by ae01 / ae03), gm09 (duplicate of om01), gm10 (duplicate of sea01), af02 (duplicate of in03).
//
// The owner may add more facts after review (e.g. medium ones once checked). ONLY facts with approved: true are
// shown anywhere in the game; set approved: false to hide one without deleting it.
//
// Format: { id, leg, kind, title, text, source, approved }
//   id       stable id from the fact file (saved in localStorage 'mj_facts' once collected; never rename)
//   leg      0 England (London -> Greenwich), 1 Netherlands / Alps (-> Lake Lucerne), 2 Balkans / Türkiye
//            (-> Cappadocia), 3 Arabia (-> Wadi Rum), 4 India (-> Isha Yoga Center); null = anywhere
//   kind     'journey' (the 2022 ride) | 'region' (an event on the real route) | 'soil' (soil science) |
//            'movement' (Save Soil's aims and results)
//   title    short card heading
//   text     card text, at most 160 characters, faithful to the source
//   source   URL of the source page
//   approved only approved facts are shown
// Game route notes: leg 3's facts come from the UAE and Oman (May 2022), which the real ride reached after Jordan;
// the game's Cappadocia leg uses geology facts only, since no Cappadocia stop is documented on the real ride.
// No load-time imports: this module is plain data plus one helper.
const FACTS = [
  { id: "ov01", leg: 0, kind: "journey", title: "Flag-off in London", text: "On 21 March 2022, Sadhguru set off from Parliament Square in London on a motorcycle ride called the Journey to Save Soil.", source: "https://www.khaleejtimes.com/entertainment/look-sadhguru-begins-30000km-bike-ride-from-uk-to-india-for-save-soil-campaign", approved: true },
  { id: "sc12", leg: 0, kind: "soil", title: "The cost of tired soil", text: "In English and Welsh farmland, soil degradation was estimated in 2010 to cost around £1.2 billion a year.", source: "https://www.gov.uk/government/publications/state-of-the-environment/summary-state-of-the-environment-soil", approved: true },
  { id: "ov02", leg: 0, kind: "journey", title: "One rider, one motorcycle", text: "Sadhguru rode alone, on a BMW K1600 GT motorcycle.", source: "https://www.khaleejtimes.com/entertainment/look-sadhguru-begins-30000km-bike-ride-from-uk-to-india-for-save-soil-campaign", approved: true },
  { id: "sc13", leg: 0, kind: "soil", title: "Erosion risk at home", text: "Over 2 million hectares of soil in England and Wales are at risk of erosion.", source: "https://www.gov.uk/government/publications/state-of-the-environment/summary-state-of-the-environment-soil", approved: true },
  { id: "uk02", leg: 0, kind: "region", title: "Lord's Cricket Ground", text: "In the UK, Sadhguru visited Lord's Cricket Ground and met members of Middlesex Cricket Club.", source: "https://www.khaleejtimes.com/entertainment/look-sadhguru-begins-30000km-bike-ride-from-uk-to-india-for-save-soil-campaign", approved: true },
  { id: "sc14", leg: 0, kind: "soil", title: "Carbon lost from fields", text: "Intensive farming has cut organic carbon in UK arable soils by about 40 to 60%.", source: "https://www.gov.uk/government/publications/state-of-the-environment/summary-state-of-the-environment-soil", approved: true },
  { id: "ov03", leg: 0, kind: "journey", title: "100 days, 30,000 km", text: "The ride was planned as 100 days and about 30,000 km, from London to south India.", source: "https://isha.sadhguru.org/en/wisdom/video/incredible-journey-30000-km-100-days-3-continents", approved: true },
  { id: "sc15", leg: 0, kind: "soil", title: "Britain's soil carbon", text: "UK soils hold about 10 billion tonnes of carbon, roughly 80 years of the UK's yearly greenhouse gas emissions.", source: "https://www.gov.uk/government/publications/state-of-the-environment/summary-state-of-the-environment-soil", approved: true },
  { id: "ov05", leg: 0, kind: "movement", title: "Why ride?", text: "Save Soil says the journey aimed to build public support for government policies that revive soil.", source: "https://isha.sadhguru.org/en/wisdom/video/incredible-journey-30000-km-100-days-3-continents", approved: true },
  { id: "nl01", leg: 1, kind: "region", title: "Through the Netherlands", text: "In the Netherlands, Sadhguru's route included The Hague and Amsterdam.", source: "https://www.freepressjournal.in/india/save-soil-storms-into-global-conscience-as-sadhguru-begins-his-100-days-journey", approved: true },
  { id: "sc01", leg: 1, kind: "soil", title: "95% of our food", text: "About 95% of our food is produced, directly or indirectly, on soil, says the UN's Food and Agriculture Organization (FAO).", source: "https://www.fao.org/newsroom/story/Polluting-our-soils-is-polluting-our-future/en", approved: true },
  { id: "ov11", leg: 1, kind: "journey", title: "Snow ahead", text: "Before leaving, Sadhguru said parts of Europe were still snowing and he would ride through it on two wheels.", source: "https://www.khaleejtimes.com/entertainment/look-sadhguru-begins-30000km-bike-ride-from-uk-to-india-for-save-soil-campaign", approved: true },
  { id: "sc02", leg: 1, kind: "soil", title: "1,000 years for 1 cm", text: "It takes about 1,000 years for nature to form just 1 cm of topsoil.", source: "https://www.fao.org/newsroom/story/Polluting-our-soils-is-polluting-our-future/en", approved: true },
  { id: "ch01", leg: 1, kind: "region", title: "A full room in Geneva", text: "In Geneva on 5 April 2022, Save Soil held an event at the UN in front of a full 754-seat room.", source: "https://www.iucn.org/news/water/202204/movement-gaining-momentum-save-soil", approved: true },
  { id: "sc03", leg: 1, kind: "soil", title: "A quarter of all life", text: "Soils host a quarter of the planet's biodiversity.", source: "http://www.fao.org/newsroom/story/Cherishing-the-ground-we-walk-on/en", approved: true },
  { id: "ov06", leg: 1, kind: "movement", title: "The 3-6% ask", text: "The movement asks governments to require at least 3-6% organic matter in farmland soil.", source: "https://www.khaleejtimes.com/uae/environment/uae-sadhguru-to-partner-with-ministry-of-climate-change-and-environment-to-save-soil", approved: true },
  { id: "ov04", leg: 1, kind: "journey", title: "Rain, snow and desert heat", text: "Sadhguru's route crossed plains, mountains and desert, through rain, snow and desert heat.", source: "https://isha.sadhguru.org/en/wisdom/video/incredible-journey-30000-km-100-days-3-continents", approved: true },
  { id: "ov13", leg: 1, kind: "movement", title: "A handbook for governments", text: "The ride came with a policy handbook, written for governments, about raising organic matter in farm soil.", source: "https://www.freepressjournal.in/amp/india/gujarat-becomes-first-indian-state-to-sign-mou-with-isha-outreach-to-save-soil", approved: true },
  { id: "sc17", leg: 2, kind: "soil", title: "Born of volcanoes", text: "Cappadocia's landscape began with volcanic eruptions: ash and pumice settled into layers of rock called tuff.", source: "https://books.openedition.org/ifeagd/3212", approved: true },
  { id: "sc07", leg: 2, kind: "soil", title: "A third degraded", text: "FAO says one third of the world's soils are moderately to highly degraded.", source: "https://www.fao.org/newsroom/detail/Soils-are-endangered-but-the-degradation-can-be-rolled-back/", approved: true },
  { id: "ov07", leg: 2, kind: "movement", title: "A goal of 3.5 billion", text: "Save Soil set a goal of reaching 3.5 billion people, about 60% of the world's voters, to show citizens want action on soil.", source: "https://www.iucn.org/news/water/202204/movement-gaining-momentum-save-soil", approved: true },
  { id: "sc18", leg: 2, kind: "soil", title: "Slow stone, fast valleys", text: "In Cappadocia, high plateaus wear away very slowly, under 1 cm per thousand years, but cut valleys erode several times faster.", source: "https://books.openedition.org/ifeagd/3212", approved: true },
  { id: "sc05", leg: 2, kind: "soil", title: "Medicine from soil", text: "Most antibiotics, including penicillin, came from soil microorganisms.", source: "http://www.fao.org/newsroom/story/Cherishing-the-ground-we-walk-on/en", approved: true },
  { id: "sc08", leg: 2, kind: "soil", title: "Topsoil washing away", text: "Soil erosion carries away an estimated 25 to 40 billion tonnes of topsoil every year, FAO says.", source: "https://www.fao.org/newsroom/detail/Soils-are-endangered-but-the-degradation-can-be-rolled-back/", approved: true },
  { id: "sc06", leg: 2, kind: "soil", title: "Soil holds carbon", text: "The top metre of the world's soil holds more carbon than the atmosphere and all land plants combined.", source: "https://www.fao.org/newsroom/detail/Soil-management-could-make-or-break-climate-change-response-efforts/it", approved: true },
  { id: "sc19", leg: 3, kind: "soil", title: "Drylands", text: "Drylands cover about 41% of the planet's land and are home to about 2 billion people.", source: "https://www.unccd.int/resources/unccd-library/fast-facts-drylands-and-rangelands-quick-rundown-our-planets-ecosystems", approved: true },
  { id: "ae01", leg: 3, kind: "region", title: "Mangroves in Abu Dhabi", text: "In Abu Dhabi on 18 May 2022, Sadhguru planted mangroves with UAE Climate Change Minister Mariam Almheiri.", source: "https://www.khaleejtimes.com/uae/environment/indian-spiritual-guru-urges-uae-to-take-leadership-role-in-region-to-save-soil", approved: true },
  { id: "sc21", leg: 3, kind: "soil", title: "A desert nation", text: "Deserts cover more than 80% of the United Arab Emirates, said the UAE's climate minister in 2022.", source: "https://thenationalnews.com/uae/government/2022/05/19/indian-spiritual-leader-sadhguru-in-dubai-for-save-the-soil-campaign", approved: true },
  { id: "ae02", leg: 3, kind: "region", title: "Farming salty soil", text: "In the UAE, a research centre for salty-soil farming, ICBA, signed an agreement with Sadhguru's Conscious Planet to protect farm soil.", source: "https://www.khaleejtimes.com/uae/environment/indian-spiritual-guru-urges-uae-to-take-leadership-role-in-region-to-save-soil", approved: true },
  { id: "sc20", leg: 3, kind: "soil", title: "Desertification", text: "At least a quarter of the world's drylands are already degraded; in drylands, land degradation is called desertification.", source: "https://www.unccd.int/resources/unccd-library/fast-facts-drylands-and-rangelands-quick-rundown-our-planets-ecosystems", approved: true },
  { id: "ae03", leg: 3, kind: "region", title: "Deserts made fertile", text: "Sadhguru spoke in Dubai on 19 May 2022, saying the UAE could lead by showing how deserts can be made fertile.", source: "https://thenationalnews.com/uae/government/2022/05/19/indian-spiritual-leader-sadhguru-in-dubai-for-save-the-soil-campaign", approved: true },
  { id: "sc09", leg: 3, kind: "soil", title: "Up to 40% of land", text: "The UN says up to 40% of the planet's land is degraded, affecting about half of humanity.", source: "https://www.unccd.int/resources/unccd-library/land-degradation-means-death-40-earths-land-depleted", approved: true },
  { id: "om01", leg: 3, kind: "region", title: "First visit to Oman", text: "On 25 May 2022, Sadhguru made his first visit to Oman, for the Save Soil mission.", source: "https://www.indemb-oman.gov.in/section/events-photo-gallery/sadhguru-on-his-maiden-visit-to-oman-for-the-noble-mission-of-save-soil-25-may-2022/", approved: true },
  { id: "un02", leg: 3, kind: "soil", title: "Restoring land by 2030", text: "At COP15 in Abidjan, countries agreed to speed up the restoration of 1 billion hectares of degraded land by 2030.", source: "https://www.unccd.int/resources/unccd-library/sustainable-soil-movement-grows-cop15-land-desertification-and-drought", approved: true },
  { id: "sc10", leg: 3, kind: "soil", title: "Restore 35%", text: "The UN's Global Land Outlook says restoring 35% of land, about 5 billion hectares, would boost food output and store more carbon.", source: "https://www.unccd.int/resources/unccd-library/existential-threats-harsh-warnings-and-hope-un-global-land-outlook", approved: true },
  { id: "sea01", leg: 4, kind: "journey", title: "Three days at sea", text: "From Port Sultan Qaboos in Oman, Sadhguru sailed three days across the Arabian Sea to India's west coast.", source: "https://www.freepressjournal.in/india/save-soil-movement-after-covering-26-nations-on-motorcycle-sadhguru-gets-a-rousing-welcome-in-india", approved: true },
  { id: "in01", leg: 4, kind: "region", title: "Welcome at Jamnagar", text: "He landed at Jamnagar, Gujarat, where the Indian Navy band played the Save Soil anthem.", source: "https://www.freepressjournal.in/india/save-soil-movement-after-covering-26-nations-on-motorcycle-sadhguru-gets-a-rousing-welcome-in-india", approved: true },
  { id: "in02", leg: 4, kind: "region", title: "A sapling to begin", text: "At Jamnagar, Sadhguru planted a sapling to mark the start of the ride's Indian leg.", source: "https://www.freepressjournal.in/india/save-soil-movement-after-covering-26-nations-on-motorcycle-sadhguru-gets-a-rousing-welcome-in-india", approved: true },
  { id: "in03", leg: 4, kind: "movement", title: "Gujarat joins first", text: "On 31 May 2022 in Ahmedabad, Gujarat signed an agreement with Isha Outreach to become the first Indian state to join the movement.", source: "https://www.freepressjournal.in/amp/india/gujarat-becomes-first-indian-state-to-sign-mou-with-isha-outreach-to-save-soil", approved: true },
  { id: "in04", leg: 4, kind: "movement", title: "World Environment Day", text: "On 5 June 2022, World Environment Day, Sadhguru presented the Save Soil policy handbook to Prime Minister Narendra Modi in Delhi.", source: "https://www.freepressjournal.in/amp/india/world-has-been-introduced-to-the-strength-of-indias-soil-pm-modi-on-sadhgurus-exemplary-save-soil-journey", approved: true },
  { id: "af05", leg: 4, kind: "movement", title: "Ten minutes a day", text: "Sadhguru has called on people to spend 10 minutes a day raising awareness of soil.", source: "https://www.thehansindia.com/news/national/100-day-save-soil-campaign-of-sadguru-concludes-749661", approved: true },
];

// Approved facts for a leg (0..4), in marker order. includeAnywhere adds the leg: null facts.
function getFactsForLeg(leg, includeAnywhere = false) {
  const r = [];
  for (let i = 0; i < FACTS.length; i++) {
    const f = FACTS[i];
    if (f.approved && (f.leg === leg || (includeAnywhere && f.leg === null))) r.push(f);
  }
  return r;
}

export { FACTS, getFactsForLeg };
