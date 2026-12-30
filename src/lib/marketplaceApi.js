import { supabase } from "./supabase";
import { estimatedDistance } from "../data/catalog";

export const emptyState = () => ({
  currentUser: null,
  profiles: [],
  listings: [],
  reservations: [],
  transactions: [],
  saved: [],
  blocked: [],
  reports: [],
  messageMeta: [],
  preferences: null,
});
// The 30 s reconcile never downloads photo bytes: listings carry a Storage URL
// (image_url), and legacy base64 photos are fetched once and cached below.
export const LISTING_COLUMNS =
  "id,seller_id,name,category,condition,price,is_free,university,campus,residence,distance,pickup,description,image_index,image_url,image_urls,status,estimated_weight,created_at,updated_at,is_demo,seed_key,archived_at,archived_by";
// Before 202612300001 is applied there is no image_urls column; fall back so
// the live site keeps working whichever lands first, the code or the migration.
const LEGACY_LISTING_COLUMNS = LISTING_COLUMNS.replace(",image_urls", "");
export const MAX_PHOTOS = 5;
export const REPORT_REASONS = [
  ["scam", "Scam or asking for payment up front"],
  ["prohibited", "Prohibited or unsafe item"],
  ["misleading", "Misleading photos or description"],
  ["harassment", "Rude, threatening or harassing"],
  ["no_show", "Did not show up for pickup"],
  ["other", "Something else"],
];
const legacyImages = new Map(); // `${id}:${updated_at}` → data URL
export const mapProfile = (row) => ({ ...row });
// All seller photos in display order; the first is the cover used on cards.
export function listingImages(row, legacyImage) {
  if (Array.isArray(row.image_urls) && row.image_urls.length)
    return row.image_urls.slice(0, MAX_PHOTOS);
  const single = row.image_url || row.image_data || legacyImage?.(row) || null;
  return single ? [single] : [];
}
export const mapListing = (row, legacyImage) => {
  const images = listingImages(row, legacyImage);
  return {
    ...row,
    sellerId: row.seller_id,
    imageIndex: row.image_index,
    images,
    image: images[0] || null,
  price: Number(row.price),
    estimatedWeight: Number(row.estimated_weight),
    createdAt: row.created_at,
  };
};
export const mapReservation = (row, codes = []) => ({
  ...row,
  listingId: row.listing_id,
  buyerId: row.buyer_id,
  sellerId: row.seller_id,
  location: row.pickup_location,
  period: row.pickup_period,
  pickupDate: row.pickup_date,
  createdAt: row.created_at,
  completedAt: row.completed_at,
  weight: Number(row.estimated_weight),
  expiresAt: row.expires_at,
  cancelledAt: row.cancelled_at,
  code: codes.find((code) => code.listing_id === row.listing_id)?.code,
});
export function readableError(error) {
  if (
    ["42703", "PGRST204"].includes(error?.code) ||
    error?.message?.includes("moderate_listing")
  )
    return "Database update required: run the pending files in supabase/migrations (see docs/NEW_SUPABASE_PROJECT.md), then Retry.";
  if (["PGRST205", "42P01", "PGRST202", "42883"].includes(error?.code))
    return "Database setup is incomplete. Run the files in supabase/migrations in order (see docs/NEW_SUPABASE_PROJECT.md), then Retry.";
  if (error?.code === "42501")
    return "You do not have permission for this action. Check your account and the database migration.";
  if (error?.code === "23505" && /report/i.test(error?.message || ""))
    return "You have already reported this. An admin will review it.";
  if (error?.code === "23505")
    return "This item was already reserved. Refresh to see its current status.";
  return (
    error?.message ||
    "Could not reach KostCycle. Check your connection and try again."
  );
}
export function check(result) {
  if (result.error) throw result.error;
  return result.data;
}
async function allRows(table, columns = "*", where = (q) => q) {
  const rows = [];
  for (let offset = 0; ; offset += 250) {
    const data = check(
      await where(supabase.from(table).select(columns))
        .order(table === "saved_items" ? "listing_id" : "id")
        .range(offset, offset + 249),
    );
    rows.push(...data);
    if (data.length < 250) return rows;
  }
}
// Old listings stored photos as base64 in image_data. Fetch those bytes only
// for rows we have not cached yet (keyed by updated_at so edits refresh).
async function legacyImageLookup() {
  const withData = await allRows("listings", "id,updated_at", (q) =>
    q.not("image_data", "is", null),
  );
  const missing = withData.filter(
    (row) => !legacyImages.has(`${row.id}:${row.updated_at}`),
  );
  for (let i = 0; i < missing.length; i += 20) {
    const rows = check(
      await supabase
        .from("listings")
        .select("id,updated_at,image_data")
        .in(
          "id",
          missing.slice(i, i + 20).map((row) => row.id),
        ),
    );
    for (const row of rows)
      legacyImages.set(`${row.id}:${row.updated_at}`, row.image_data);
  }
  return (row) => legacyImages.get(`${row.id}:${row.updated_at}`) || null;
}
async function fetchListings() {
  try {
    return await allRows("listings", LISTING_COLUMNS);
  } catch (error) {
    if (!["42703", "PGRST204"].includes(error?.code)) throw error;
    return allRows("listings", LEGACY_LISTING_COLUMNS);
  }
}
// Tables added by 202612300001 read as empty until that migration is applied.
async function optionalRows(table, columns) {
  try {
    return await allRows(table, columns);
  } catch (error) {
    if (["PGRST205", "42P01"].includes(error?.code)) return [];
    throw error;
  }
}
export async function fetchMarketplace(userId) {
  const [
    listings,
    legacyImage,
    profiles,
    reservations,
    saved,
    codes,
    messageMeta,
    preferences,
    blocks,
    reports,
  ] = await Promise.all([
    fetchListings(),
    legacyImageLookup(),
    allRows("profiles"),
    userId ? allRows("reservations") : [],
    userId ? allRows("saved_items") : [],
    userId ? supabase.rpc("my_pickup_codes").then(check) : [],
    // Metadata only (no message text) for unread dots; RLS limits it to my threads.
    userId
      ? allRows(
          "reservation_messages",
          "id,reservation_id,sender_id,created_at",
        )
      : [],
    userId
      ? supabase
          .from("profile_preferences")
          .select("interests")
          .maybeSingle()
          .then(check)
      : null,
    // Only my own blocks (RLS). Reports: my own, or every report for admins.
    userId ? optionalRows("user_blocks", "blocker_id,blocked_id") : [],
    userId ? optionalRows("reports") : [],
  ]);
  const mappedReservations = reservations.map((row) =>
    mapReservation(row, codes),
  );
  const currentUser = profiles.find((profile) => profile.id === userId) || null;
  if (userId && !currentUser)
    throw new Error(
      "Your student profile is missing. Apply the KostCycle migration, which backfills existing accounts, then retry.",
    );
  return {
    currentUser,
    profiles: profiles.map(mapProfile),
    listings: listings.map((row) => mapListing(row, legacyImage)),
    reservations: mappedReservations,
    transactions: mappedReservations.filter(
      (row) => row.status === "COMPLETED",
    ),
    saved: saved.map((row) => row.listing_id),
    blocked: blocks
      .filter((row) => row.blocker_id === userId)
      .map((row) => row.blocked_id),
    reports,
    messageMeta,
    preferences: preferences?.interests ?? null,
  };
}
export function listingPayload(listing) {
  return {
    name: listing.name.trim(),
    category: listing.category,
    condition: listing.condition,
    price: listing.price,
    residence: listing.residence,
    distance: estimatedDistance(listing.residence),
    pickup: listing.pickup,
    description: listing.description.trim(),
    image_index: listing.imageIndex ?? 0,
    ...photoPayload(listing.images ?? (listing.image ? [listing.image] : [])),
  };
}
// New photos live in Storage (image_urls, first = cover). A base64 photo is
// only kept for older listings, and only when it is the sole photo.
export function photoPayload(images, { withList = true } = {}) {
  const urls = images.filter(
    (src) => typeof src === "string" && /^https?:\/\//.test(src),
  );
  const inline =
    !urls.length && images.find((src) => String(src).startsWith("data:"));
  return {
    ...(withList ? { image_urls: urls.slice(0, MAX_PHOTOS) } : {}),
    image_url: urls[0] || null,
    image_data: inline || null,
  };
}
