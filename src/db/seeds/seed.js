const { getPool } = require('../../config/db');

const SPORTS_SEED = [
  { id: 'sport_box_cricket', slug: 'boxCricket', name: 'Box Cricket', icon_key: 'box_cricket', bg_hex: '#EFF6FF', is_explore: 1, is_venue: 1, is_interest: 1, sort: 1 },
  { id: 'sport_football', slug: 'football', name: 'Football', icon_key: 'football', bg_hex: '#ECFDF5', is_explore: 0, is_venue: 1, is_interest: 1, sort: 2 },
  { id: 'sport_badminton', slug: 'badminton', name: 'Badminton', icon_key: 'badminton', bg_hex: '#FEF3C7', is_explore: 1, is_venue: 1, is_interest: 1, sort: 3 },
  { id: 'sport_pickleball', slug: 'pickleball', name: 'Pickleball', icon_key: 'pickleball', bg_hex: '#F0FDF4', is_explore: 1, is_venue: 1, is_interest: 1, sort: 4 },
  { id: 'sport_table_tennis', slug: 'tableTennis', name: 'Table Tennis', icon_key: 'table_tennis', bg_hex: '#FDF2F8', is_explore: 0, is_venue: 0, is_interest: 1, sort: 5 },
  { id: 'sport_basketball', slug: 'basketball', name: 'Basketball', icon_key: 'basketball', bg_hex: '#FFF7ED', is_explore: 0, is_venue: 0, is_interest: 1, sort: 6 },
  { id: 'sport_running', slug: 'running', name: 'Running', icon_key: 'running', bg_hex: '#EFF6FF', is_explore: 0, is_venue: 0, is_interest: 1, sort: 7 },
  { id: 'sport_cycling', slug: 'cycling', name: 'Cycling', icon_key: 'cycling', bg_hex: '#ECFEFF', is_explore: 0, is_venue: 0, is_interest: 1, sort: 8 },
  { id: 'sport_gaming', slug: 'gaming', name: 'Gaming', icon_key: 'gaming', bg_hex: '#F5F3FF', is_explore: 0, is_venue: 0, is_interest: 1, sort: 9 },
  { id: 'sport_hiking', slug: 'hiking', name: 'Hiking', icon_key: 'hiking', bg_hex: '#ECFDF5', is_explore: 0, is_venue: 0, is_interest: 1, sort: 10 },
  { id: 'sport_yoga', slug: 'yoga', name: 'Yoga', icon_key: 'yoga', bg_hex: '#FAF5FF', is_explore: 0, is_venue: 0, is_interest: 1, sort: 11 },
  { id: 'sport_dance', slug: 'dance', name: 'Dance', icon_key: 'dance', bg_hex: '#FFF1F2', is_explore: 0, is_venue: 0, is_interest: 1, sort: 12 },
  { id: 'sport_gym', slug: 'gym', name: 'Gym', icon_key: 'gym', bg_hex: '#F8FAFC', is_explore: 0, is_venue: 0, is_interest: 1, sort: 13 },
  { id: 'sport_shopping', slug: 'shopping', name: 'Shopping', icon_key: 'shopping', bg_hex: '#FDF4FF', is_explore: 0, is_venue: 0, is_interest: 1, sort: 14 },
  { id: 'sport_photography', slug: 'photography', name: 'Photography', icon_key: 'photography', bg_hex: '#F0F9FF', is_explore: 0, is_venue: 0, is_interest: 1, sort: 15 },
  { id: 'sport_volleyball', slug: 'volleyball', name: 'Volleyball', icon_key: 'volleyball', bg_hex: '#FFFBEB', is_explore: 0, is_venue: 0, is_interest: 1, sort: 16 },
  { id: 'sport_movies', slug: 'movies', name: 'Movies', icon_key: 'movies', bg_hex: '#FEF2F2', is_explore: 0, is_venue: 0, is_interest: 1, sort: 17 },
  { id: 'sport_walking', slug: 'walking', name: 'Walking', icon_key: 'walking', bg_hex: '#F0FDF4', is_explore: 0, is_venue: 0, is_interest: 1, sort: 18 },
  { id: 'sport_hangouts', slug: 'hangouts', name: 'Hangouts', icon_key: 'hangouts', bg_hex: '#EEF2FF', is_explore: 0, is_venue: 0, is_interest: 1, sort: 19 },
  { id: 'sport_cafe_hangouts', slug: 'cafeHangout', name: 'Cafe Hangouts', icon_key: 'cafe', bg_hex: '#FFF7ED', is_explore: 1, is_venue: 0, is_interest: 1, sort: 20 },
  { id: 'sport_tennis', slug: 'tennis', name: 'Tennis', icon_key: 'tennis', bg_hex: '#ECFDF5', is_explore: 0, is_venue: 1, is_interest: 0, sort: 21 },
];

const VENUES_SEED = [
  {
    id: 'venue_sidsar_arena',
    name: 'Sports Arena Sidsar',
    address: 'Sidsar Road, Near Engineering College, Bhavnagar',
    city: 'Bhavnagar',
    latitude: 21.7235,
    longitude: 72.1319,
    rating: 4.8,
    reviews_count: 142,
    supported_sports: ['Box Cricket', 'Pickleball'],
    image_urls: ['venue_sidsar_1', 'venue_sidsar_2'],
    facilities: ['Floodlights', 'Free Parking', 'Drinking Water', 'Washrooms', 'Equipment Rental'],
    operating_hours: '06:00 AM - 11:00 PM',
    open_minute: 360,
    close_minute: 1380,
    rules: [
      'Non-marking sports shoes or turf studs only',
      'Arrive 10 minutes before slot start time',
      'No outside food or smoking on the turf',
    ],
    cancellation_policy: '100% refund if cancelled 24+ hours prior, 50% refund between 12-24 hours, no refund under 12 hours.',
    starting_price_paise: 60000,
    timezone: 'Asia/Kolkata',
    utc_offset_minutes: 330,
    is_popular: 1,
  },
  {
    id: 'venue_bhavnagar_club',
    name: 'Bhavnagar Sports Club',
    address: 'Waghawadi Road, Vidyanagar, Bhavnagar',
    city: 'Bhavnagar',
    latitude: 21.7580,
    longitude: 72.1465,
    rating: 4.7,
    reviews_count: 98,
    supported_sports: ['Badminton', 'Tennis'],
    image_urls: ['venue_bsc_1', 'venue_bsc_2'],
    facilities: ['Indoor Wooden Courts', 'Changing Rooms', 'Locker Facility', 'Drinking Water', 'Parking'],
    operating_hours: '05:30 AM - 10:30 PM',
    open_minute: 330,
    close_minute: 1350,
    rules: [
      'Strict non-marking indoor badminton/tennis shoes required',
      'Carry your own rackets or rent at reception',
    ],
    cancellation_policy: '100% refund if cancelled 24+ hours prior, 50% refund between 12-24 hours, no refund under 12 hours.',
    starting_price_paise: 50000,
    timezone: 'Asia/Kolkata',
    utc_offset_minutes: 330,
    is_popular: 1,
  },
  {
    id: 'venue_victoria_turf',
    name: 'Victoria Park Turf',
    address: 'Near Victoria Park, Kaliyabid, Bhavnagar',
    city: 'Bhavnagar',
    latitude: 21.7450,
    longitude: 72.1380,
    rating: 4.6,
    reviews_count: 115,
    supported_sports: ['Football', 'Box Cricket'],
    image_urls: ['venue_vpt_1', 'venue_vpt_2'],
    facilities: ['FIFA-Grade Turf', 'LED Floodlights', 'Cafe Counter', 'Parking', 'First Aid'],
    operating_hours: '06:00 AM - 11:30 PM',
    open_minute: 360,
    close_minute: 1410,
    rules: [
      'No metal studs allowed on turf',
      'Damage to nets or lights is chargeable',
    ],
    cancellation_policy: '100% refund if cancelled 24+ hours prior, 50% refund between 12-24 hours, no refund under 12 hours.',
    starting_price_paise: 100000,
    timezone: 'Asia/Kolkata',
    utc_offset_minutes: 330,
    is_popular: 1,
  },
  {
    id: 'venue_bodakdev_academy',
    name: 'Bodakdev Sports Academy',
    address: 'Sindhu Bhavan Road, Bodakdev, Ahmedabad',
    city: 'Ahmedabad',
    latitude: 23.0395,
    longitude: 72.5066,
    rating: 4.9,
    reviews_count: 210,
    supported_sports: ['Pickleball'],
    image_urls: ['venue_bsa_1', 'venue_bsa_2'],
    facilities: ['Pro Cushion Courts', 'Floodlights', 'Pro Shop', 'Lounge', 'Parking'],
    operating_hours: '06:00 AM - 11:00 PM',
    open_minute: 360,
    close_minute: 1380,
    rules: [
      'Court shoes mandatory',
      'Paddles available on rent at desk',
    ],
    cancellation_policy: '100% refund if cancelled 24+ hours prior, 50% refund between 12-24 hours, no refund under 12 hours.',
    starting_price_paise: 70000,
    timezone: 'Asia/Kolkata',
    utc_offset_minutes: 330,
    is_popular: 1,
  },
];

const COURTS_SEED = [
  { id: 'court_sidsar_cricket_1', venue_id: 'venue_sidsar_arena', name: 'Box Cricket Turf 1', sport_name: 'Box Cricket', capacity: 16, surface_type: 'Artificial Turf', hourly_rate_paise: 80000 },
  { id: 'court_sidsar_pickleball_1', venue_id: 'venue_sidsar_arena', name: 'Pickleball Court 1', sport_name: 'Pickleball', capacity: 4, surface_type: 'Acrylic Cushion', hourly_rate_paise: 60000 },
  { id: 'court_bsc_badminton_1', venue_id: 'venue_bhavnagar_club', name: 'Indoor Badminton Court 1', sport_name: 'Badminton', capacity: 4, surface_type: 'Wooden Synthetic', hourly_rate_paise: 50000 },
  { id: 'court_bsc_tennis_1', venue_id: 'venue_bhavnagar_club', name: 'Tennis Hard Court 1', sport_name: 'Tennis', capacity: 4, surface_type: 'Hard Court', hourly_rate_paise: 90000 },
  { id: 'court_vpt_football_1', venue_id: 'venue_victoria_turf', name: '7v7 Football Turf', sport_name: 'Football', capacity: 14, surface_type: 'FIFA Pro Turf', hourly_rate_paise: 120000 },
  { id: 'court_vpt_cricket_1', venue_id: 'venue_victoria_turf', name: 'Box Cricket Arena', sport_name: 'Box Cricket', capacity: 16, surface_type: 'Turf', hourly_rate_paise: 100000 },
  { id: 'court_bsa_pickleball_1', venue_id: 'venue_bodakdev_academy', name: 'Pro Pickleball Court 1', sport_name: 'Pickleball', capacity: 4, surface_type: 'Pro Cushion', hourly_rate_paise: 70000 },
];

const COUPONS_SEED = [
  {
    code: 'TOLII150',
    title: 'Flat ₹150 Off',
    description: 'Get flat ₹150 off on bookings of ₹500 or more',
    discount_type: 'FIXED_PAISE',
    discount_value: 15000,
    min_booking_paise: 50000,
    max_discount_paise: 15000,
    max_uses_per_user: 1,
    max_total_uses: 1000,
    applicable_sports: null,
  },
  {
    code: 'PLAYSPORTS20',
    title: '20% Off Up to ₹200',
    description: '20% instant discount up to ₹200 on orders above ₹600',
    discount_type: 'PERCENTAGE',
    discount_value: 20,
    min_booking_paise: 60000,
    max_discount_paise: 20000,
    max_uses_per_user: 3,
    max_total_uses: 5000,
    applicable_sports: null,
  },
  {
    code: 'CRICKET100',
    title: '₹100 Off Box Cricket',
    description: 'Flat ₹100 off on Box Cricket & Cricket turf bookings above ₹700',
    discount_type: 'FIXED_PAISE',
    discount_value: 10000,
    min_booking_paise: 70000,
    max_discount_paise: 10000,
    max_uses_per_user: 2,
    max_total_uses: 2000,
    applicable_sports: ['Box Cricket', 'Cricket'],
  },
  {
    code: 'WEEKENDVIP',
    title: '15% Off Up to ₹150',
    description: '15% off up to ₹150 on bookings of ₹500 or more',
    discount_type: 'PERCENTAGE',
    discount_value: 15,
    min_booking_paise: 50000,
    max_discount_paise: 15000,
    max_uses_per_user: 2,
    max_total_uses: 3000,
    applicable_sports: null,
  },
];

const COMMUNITIES_SEED = [
  { id: 'comm_1', title: 'Box Cricket Bhavnagar', description: 'Daily evening turf cricket matches, friendly leagues, and squad fill-ins across Bhavnagar.', sport_category: 'boxCricket', city: 'Bhavnagar', avatar_initials: 'BC', icon_key: 'box_cricket', icon_color_hex: '#063E9E', icon_bg_hex: '#EFF6FF', is_discoverable: 1 },
  { id: 'comm_2', title: 'Weekend Cyclists', description: 'Morning highway rides, Victoria Park loops, and breakfast cycling meetups.', sport_category: 'cycling', city: 'Bhavnagar', avatar_initials: 'WC', icon_key: 'cycling', icon_color_hex: '#0891B2', icon_bg_hex: '#ECFEFF', is_discoverable: 1 },
  { id: 'comm_3', title: 'Pickleball Players', description: 'Find doubles partners, practice drills, and book courts together.', sport_category: 'pickleball', city: 'Bhavnagar', avatar_initials: 'PP', icon_key: 'pickleball', icon_color_hex: '#16A34A', icon_bg_hex: '#F0FDF4', is_discoverable: 1 },
  { id: 'comm_4', title: 'Bhavnagar Football', description: '7v7 and 5v5 turf football games every evening. All skill levels welcome.', sport_category: 'football', city: 'Bhavnagar', avatar_initials: 'BF', icon_key: 'football', icon_color_hex: '#059669', icon_bg_hex: '#ECFDF5', is_discoverable: 1 },
  { id: 'disc_1', title: 'Sports & Games', description: 'Open multi-sport community for badminton, table tennis, volleyball, and weekend tournaments.', sport_category: 'badminton', city: 'Bhavnagar', avatar_initials: 'SG', icon_key: 'badminton', icon_color_hex: '#D97706', icon_bg_hex: '#FEF3C7', is_discoverable: 1 },
  { id: 'disc_2', title: 'Cycling Crew', description: 'Endurance and casual riders exploring coastal and city trails.', sport_category: 'cycling', city: 'Bhavnagar', avatar_initials: 'CC', icon_key: 'cycling', icon_color_hex: '#0284C7', icon_bg_hex: '#E0F2FE', is_discoverable: 1 },
  { id: 'disc_3', title: 'Weekend Out', description: 'Cafe hangouts, movies, walks, and social weekend plans around town.', sport_category: 'cafeHangout', city: 'Bhavnagar', avatar_initials: 'WO', icon_key: 'cafe', icon_color_hex: '#EA580C', icon_bg_hex: '#FFF7ED', is_discoverable: 1 },
];

const BANNERS_SEED = [
  {
    id: 'banner_1',
    badge: 'EXPLORE NEARBY',
    title: 'Find Your Next Game',
    subtitle: 'Join verified sports matches & social hangouts happening today.',
    gradient_start_hex: '#063E9E',
    gradient_end_hex: '#0284C7',
    image_key: 'banner_explore',
    cta_route: 'tab:explore',
    sort_order: 1,
  },
  {
    id: 'banner_2',
    badge: 'COMMUNITY VIBES',
    title: 'Meet. Play. Repeat.',
    subtitle: 'Connect with local players, book turfs, and build your squad.',
    gradient_start_hex: '#0F766E',
    gradient_end_hex: '#10B981',
    image_key: 'banner_community',
    cta_route: 'tab:venues',
    sort_order: 2,
  },
  {
    id: 'banner_3',
    badge: 'HOST A MATCH',
    title: 'Host Your Own Match',
    subtitle: 'Pick a venue, set your rules, and invite players in seconds.',
    gradient_start_hex: '#7C3AED',
    gradient_end_hex: '#EC4899',
    image_key: 'banner_host',
    cta_route: 'action:host',
    sort_order: 3,
  },
];

const OUTINGS_SEED = [
  {
    id: 'outing_ghogha_beach',
    slug: 'ghogha-beach-sunset-point',
    name: 'Ghogha Beach Sunset Point',
    category: 'Beaches',
    kind: 'place',
    short_description: 'Quiet coastline ideal for golden-hour walks, sea breeze & photography.',
    description:
      'Located just a short drive from Bhavnagar city, Ghogha Beach offers wide open horizons, calm evening winds, and stunning golden sunsets — a favourite spot for photography walks and weekend group hangouts.',
    city: 'Bhavnagar',
    area: 'Ghogha',
    address: 'Ghogha Coastline, Bhavnagar District, Gujarat',
    latitude: 21.6822,
    longitude: 72.2756,
    cover_image_url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=900&q=80',
    gallery_urls: ['https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=900&q=80'],
    things_to_do: ['Sunset Photography', 'Beach Walk', 'Acoustic Jamming', 'Group Hangouts'],
    facilities: ['Open Parking', 'Tea Stalls Nearby', 'Scenic Viewpoint'],
    best_time_to_visit: '5:00 PM - 7:15 PM',
    rating: 4.7,
    review_count: 164,
    is_featured: 1,
  },
  {
    id: 'outing_victoria_park',
    slug: 'victoria-park-nature-trail',
    name: 'Victoria Park Nature Trail',
    category: 'Parks',
    kind: 'place',
    short_description: 'Lush urban forest reserve perfect for morning runs, cycling & birdwatching.',
    description:
      'One of the oldest green reserves in Gujarat, Victoria Park is packed with shaded walking loops, deer habitats, peaceful ponds, and fresh air every morning.',
    city: 'Bhavnagar',
    area: 'Victoria Park Road',
    address: 'Victoria Park, Kaliyabid, Bhavnagar 364002',
    latitude: 21.7418,
    longitude: 72.1445,
    cover_image_url: 'https://images.unsplash.com/photo-1441974231531-c6227db76b6e?w=900&q=80',
    gallery_urls: [],
    things_to_do: ['Morning Running', 'Nature Photography', 'Birdwatching', 'Cycling Loop'],
    facilities: ['Walking Track', 'Parking', 'Drinking Water', 'Restrooms'],
    best_time_to_visit: '6:00 AM - 8:30 AM',
    rating: 4.8,
    review_count: 312,
    is_featured: 1,
  },
  {
    id: 'outing_bortalav_lake',
    slug: 'bortalav-gaurishankar-lake',
    name: 'Bortalav (Gaurishankar) Lake',
    category: 'Lakes',
    kind: 'place',
    short_description: 'Scenic lakeside promenade popular for sunset strolls & casual meetups.',
    description:
      'Spread across a tranquil stretch in western Bhavnagar, Bortalav Lake features wide breezy paths, shimmering evening reflections, and plenty of room for group conversations and cycling.',
    city: 'Bhavnagar',
    area: 'Bortalav',
    address: 'Gaurishankar Lake Road, Bhavnagar 364003',
    latitude: 21.7510,
    longitude: 72.1170,
    cover_image_url: 'https://images.unsplash.com/photo-1439066615861-d1af74d74000?w=900&q=80',
    gallery_urls: [],
    things_to_do: ['Evening Walk', 'Lake Photography', 'Cycling', 'Picnic & Hangout'],
    facilities: ['Promenade', 'Seating Benches', 'Food Carts', 'Parking'],
    best_time_to_visit: '5:30 PM - 7:30 PM',
    rating: 4.6,
    review_count: 198,
    is_featured: 0,
  },
  {
    id: 'outing_takhteshwar_jam',
    slug: 'takhteshwar-hilltop-sunset-jam',
    name: 'Takhteshwar Hilltop Sunset Jam',
    category: 'Music & Jam',
    kind: 'activity',
    short_description: 'Unplugged weekend singing & acoustic guitar sessions overlooking the city.',
    description:
      'Bring your guitar, ukulele, cajon or just your love for music! Local singers, musicians and listeners gather every weekend evening near the breezy hilltop steps.',
    city: 'Bhavnagar',
    area: 'Takhteshwar',
    address: 'Takhteshwar Hill Viewpoint, Bhavnagar 364001',
    latitude: 21.7568,
    longitude: 72.1449,
    cover_image_url: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=900&q=80',
    gallery_urls: [],
    things_to_do: ['Live Acoustic Jam', 'Group Singing', 'City Panorama Views', 'Meet Local Creators'],
    facilities: ['Open Amphitheatre Steps', 'City Viewpoint', 'Nearby Cafes'],
    best_time_to_visit: '6:00 PM - 8:30 PM',
    rating: 4.9,
    review_count: 87,
    is_featured: 1,
  },
  {
    id: 'outing_nilambag_photowalk',
    slug: 'weekend-photography-walk',
    name: 'Weekend Photography Walk',
    category: 'Photography',
    kind: 'activity',
    short_description: 'Guided golden-hour street & heritage architecture photo walk.',
    description:
      'Open to smartphone and DSLR photographers alike. Explore classic arches, vibrant morning markets, and warm golden light with fellow TOLII creators.',
    city: 'Bhavnagar',
    area: 'Nilambag',
    address: 'Nilambag Circle Heritage Route, Bhavnagar 364002',
    latitude: 21.7712,
    longitude: 72.1394,
    cover_image_url: 'https://images.unsplash.com/photo-1516035069371-29a1b244cc32?w=900&q=80',
    gallery_urls: [],
    things_to_do: ['Street Photography', 'Composition Tips', 'Coffee Debrief After'],
    facilities: ['Guided Route', 'Beginner Friendly'],
    best_time_to_visit: '6:30 AM - 9:00 AM',
    rating: 4.7,
    review_count: 54,
    is_featured: 0,
  },
];

async function seedOutings(connOrPool) {
  for (const o of OUTINGS_SEED) {
    await connOrPool.execute(
      `INSERT IGNORE INTO outing_places (
         id, slug, name, category, kind, short_description, description,
         city, area, address, latitude, longitude, cover_image_url,
         gallery_urls, things_to_do, facilities, best_time_to_visit,
         rating, review_count, is_featured, is_active
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        o.id,
        o.slug,
        o.name,
        o.category,
        o.kind,
        o.short_description,
        o.description,
        o.city,
        o.area,
        o.address,
        o.latitude,
        o.longitude,
        o.cover_image_url,
        JSON.stringify(o.gallery_urls),
        JSON.stringify(o.things_to_do),
        JSON.stringify(o.facilities),
        o.best_time_to_visit,
        o.rating,
        o.review_count,
        o.is_featured,
      ]
    );
  }
}

async function runSeeds(poolOverride = null) {
  const pool = poolOverride || getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    for (const s of SPORTS_SEED) {
      await conn.execute(
        `INSERT INTO sports_categories (id, slug, name, icon_key, bg_hex, is_explore_category, is_venue_sport, is_interest_option, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           icon_key = VALUES(icon_key),
           bg_hex = VALUES(bg_hex),
           is_explore_category = VALUES(is_explore_category),
           is_venue_sport = VALUES(is_venue_sport),
           is_interest_option = VALUES(is_interest_option),
           sort_order = VALUES(sort_order)`,
        [s.id, s.slug, s.name, s.icon_key, s.bg_hex, s.is_explore, s.is_venue, s.is_interest, s.sort]
      );
    }

    for (const v of VENUES_SEED) {
      await conn.execute(
        `INSERT INTO venues (
           id, name, address, city, latitude, longitude, rating, reviews_count,
           supported_sports, image_urls, facilities, operating_hours, open_minute, close_minute,
           rules, cancellation_policy, starting_price_paise, timezone, utc_offset_minutes, is_popular, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           address = VALUES(address),
           city = VALUES(city),
           latitude = VALUES(latitude),
           longitude = VALUES(longitude),
           rating = VALUES(rating),
           reviews_count = VALUES(reviews_count),
           supported_sports = VALUES(supported_sports),
           image_urls = VALUES(image_urls),
           facilities = VALUES(facilities),
           operating_hours = VALUES(operating_hours),
           open_minute = VALUES(open_minute),
           close_minute = VALUES(close_minute),
           rules = VALUES(rules),
           cancellation_policy = VALUES(cancellation_policy),
           starting_price_paise = VALUES(starting_price_paise),
           timezone = VALUES(timezone),
           utc_offset_minutes = VALUES(utc_offset_minutes),
           is_popular = VALUES(is_popular)`,
        [
          v.id, v.name, v.address, v.city, v.latitude, v.longitude, v.rating, v.reviews_count,
          JSON.stringify(v.supported_sports), JSON.stringify(v.image_urls), JSON.stringify(v.facilities),
          v.operating_hours, v.open_minute, v.close_minute, JSON.stringify(v.rules),
          v.cancellation_policy, v.starting_price_paise, v.timezone, v.utc_offset_minutes, v.is_popular,
        ]
      );
    }

    for (const c of COURTS_SEED) {
      await conn.execute(
        `INSERT INTO venue_courts (id, venue_id, name, sport_name, capacity, surface_type, hourly_rate_paise, min_booking_minutes, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 30, 1)
         ON DUPLICATE KEY UPDATE
           venue_id = VALUES(venue_id),
           name = VALUES(name),
           sport_name = VALUES(sport_name),
           capacity = VALUES(capacity),
           surface_type = VALUES(surface_type),
           hourly_rate_paise = VALUES(hourly_rate_paise)`,
        [c.id, c.venue_id, c.name, c.sport_name, c.capacity, c.surface_type, c.hourly_rate_paise]
      );
    }

    for (const cp of COUPONS_SEED) {
      await conn.execute(
        `INSERT INTO coupons (
           code, title, description, discount_type, discount_value,
           min_booking_paise, max_discount_paise, max_uses_per_user, max_total_uses,
           applicable_sports, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           title = VALUES(title),
           description = VALUES(description),
           discount_type = VALUES(discount_type),
           discount_value = VALUES(discount_value),
           min_booking_paise = VALUES(min_booking_paise),
           max_discount_paise = VALUES(max_discount_paise),
           max_uses_per_user = VALUES(max_uses_per_user),
           max_total_uses = VALUES(max_total_uses),
           applicable_sports = VALUES(applicable_sports)`,
        [
          cp.code, cp.title, cp.description, cp.discount_type, cp.discount_value,
          cp.min_booking_paise, cp.max_discount_paise, cp.max_uses_per_user, cp.max_total_uses,
          cp.applicable_sports ? JSON.stringify(cp.applicable_sports) : null,
        ]
      );
    }

    for (const cm of COMMUNITIES_SEED) {
      await conn.execute(
        `INSERT INTO communities (
           id, title, description, sport_category, city, avatar_initials,
           icon_key, icon_color_hex, icon_bg_hex, is_discoverable, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           title = VALUES(title),
           description = VALUES(description),
           sport_category = VALUES(sport_category),
           city = VALUES(city),
           avatar_initials = VALUES(avatar_initials),
           icon_key = VALUES(icon_key),
           icon_color_hex = VALUES(icon_color_hex),
           icon_bg_hex = VALUES(icon_bg_hex),
           is_discoverable = VALUES(is_discoverable)`,
        [
          cm.id, cm.title, cm.description, cm.sport_category, cm.city,
          cm.avatar_initials, cm.icon_key, cm.icon_color_hex, cm.icon_bg_hex, cm.is_discoverable,
        ]
      );

      await conn.execute(
        `INSERT INTO chat_rooms (id, room_type, community_id, title, is_active)
         VALUES (?, 'community', ?, ?, 1)
         ON DUPLICATE KEY UPDATE title = VALUES(title), is_active = 1`,
        [cm.id, cm.id, cm.title]
      );
    }

    for (const b of BANNERS_SEED) {
      await conn.execute(
        `INSERT INTO banners (id, badge, title, subtitle, gradient_start_hex, gradient_end_hex, image_key, cta_route, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           badge = VALUES(badge),
           title = VALUES(title),
           subtitle = VALUES(subtitle),
           gradient_start_hex = VALUES(gradient_start_hex),
           gradient_end_hex = VALUES(gradient_end_hex),
           image_key = VALUES(image_key),
           cta_route = VALUES(cta_route),
           sort_order = VALUES(sort_order)`,
        [b.id, b.badge, b.title, b.subtitle, b.gradient_start_hex, b.gradient_end_hex, b.image_key, b.cta_route, b.sort_order]
      );
    }

    await seedOutings(conn);

    await conn.execute(
      `INSERT INTO app_configs (config_key, config_value)
       VALUES ('app_settings', ?)
       ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
      [
        JSON.stringify({
          minSupportedVersion: '1.0.0',
          latestVersion: '1.0.0',
          forceUpdate: false,
          maintenanceMode: false,
          supportEmail: 'support@tolii.app',
          razorpayMode: 'test',
        }),
      ]
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

if (require.main === module) {
  runSeeds()
    .then(() => {
      console.log('Seed data applied successfully.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}

module.exports = { runSeeds, seedOutings, SPORTS_SEED, VENUES_SEED, COURTS_SEED, COUPONS_SEED, COMMUNITIES_SEED, BANNERS_SEED, OUTINGS_SEED };
