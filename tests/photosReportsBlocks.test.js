import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = [
  "202609210001_kostcycle_multiuser.sql",
  "202610120001_feedback_admin_demo.sql",
  "202610260001_binus_student_email.sql",
  "202611210001_reservations_chat_images.sql",
  "202612300001_photos_reports_blocks.sql",
];
const seller = "11111111-1111-4111-8111-111111111111";
const buyer = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const fourth = "44444444-4444-4444-8444-444444444444";
const staff = "55555555-5555-4555-8555-555555555555";

const STUBS = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users(id uuid primary key, email text,
    raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  create schema storage;
  create table storage.buckets(id text primary key, name text, public boolean,
    file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets(id), name text, owner uuid default auth.uid());
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
  alter table storage.objects enable row level security;
`;

const photo = (owner, name) =>
  `https://abcdefgh.supabase.co/storage/v1/object/public/listing-images/${owner}/${name}.webp`;

async function setup() {
  const db = new PGlite();
  await db.exec(STUBS);
  for (const file of MIGRATIONS)
    await db.exec(
      await readFile(
        new URL(`../supabase/migrations/${file}`, import.meta.url),
        "utf8",
      ),
    );
  await db.query(
    `insert into auth.users(id,email,raw_user_meta_data) values
      ($1,'seller@binus.ac.id','{"name":"Seller"}'),
      ($2,'buyer@binus.ac.id','{"name":"Buyer"}'),
      ($3,'other@binus.ac.id','{"name":"Other"}'),
      ($4,'fourth@binus.ac.id','{"name":"Fourth"}'),
      ($5,'staff@binus.ac.id','{"name":"Staff"}')`,
    [seller, buyer, other, fourth, staff],
  );
  await db.query("update public.profiles set role='admin' where id=$1", [
    staff,
  ]);
  const query = async (sql, args = []) => (await db.query(sql, args)).rows;
  const as = async (id) => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      id || "",
    ]);
    await db.exec(id ? "set role authenticated" : "set role anon");
  };
  const admin = async (sql, args = []) => {
    await db.exec("reset role");
    return query(sql, args);
  };
  const listing = async (name = "Desk fan", extra = {}) => {
    await as(seller);
    return (
      await query(
        "insert into listings(seller_id,name,category,condition,price,residence,pickup,description,image_urls) values($1,$2,'Fans','Good',50000,'Newton Kost',array['Today','Tomorrow'],'Works well',$3) returning id",
        [seller, name, extra.images || []],
      )
    )[0].id;
  };
  return { db, query, as, admin, listing };
}

test("listings keep up to five photos in the seller's folder, cover mirrored to image_url", async () => {
  const { db, query, as, admin, listing } = await setup();
  try {
    const urls = [photo(seller, "a"), photo(seller, "b"), photo(seller, "c")];
    const id = await listing("Lamp", { images: urls });
    let [row] = await admin(
      "select image_url, image_urls from listings where id=$1",
      [id],
    );
    assert.equal(row.image_url, urls[0]);
    assert.deepEqual(row.image_urls, urls);

    // Reorder: the new first photo becomes the cover.
    await as(seller);
    await query("update listings set image_urls=$2 where id=$1", [
      id,
      [urls[2], urls[0]],
    ]);
    [row] = await admin(
      "select image_url, image_urls from listings where id=$1",
      [id],
    );
    assert.equal(row.image_url, urls[2]);

    // An older app version that only writes image_url still stays consistent.
    await as(seller);
    await query("update listings set image_url=$2 where id=$1", [
      id,
      photo(seller, "d"),
    ]);
    [row] = await admin("select image_urls from listings where id=$1", [id]);
    assert.deepEqual(row.image_urls, [photo(seller, "d")]);

    // Removing every photo clears the cover too.
    await as(seller);
    await query("update listings set image_urls='{}' where id=$1", [id]);
    [row] = await admin("select image_url from listings where id=$1", [id]);
    assert.equal(row.image_url, null);

    // Old-style insert with only image_url fills image_urls.
    await as(seller);
    const [legacy] = await query(
      "insert into listings(seller_id,name,category,condition,price,residence,pickup,description,image_url) values($1,'Chair','Furniture','Good',0,'Newton Kost',array['Today'],'Ok',$2) returning image_urls",
      [seller, photo(seller, "e")],
    );
    assert.deepEqual(legacy.image_urls, [photo(seller, "e")]);

    // Six photos, someone else's folder, or a foreign host are refused.
    const six = ["1", "2", "3", "4", "5", "6"].map((n) => photo(seller, n));
    await assert.rejects(listing("Too many", { images: six }), /check/);
    await assert.rejects(
      listing("Foreign", { images: [photo(seller, "a"), photo(buyer, "x")] }),
      /check/,
    );
    await assert.rejects(
      listing("Host", {
        images: [`https://evil.example.com/listing-images/${seller}/a.webp`],
      }),
      /check/,
    );
    const five = six.slice(0, 5);
    assert.ok(await listing("Five", { images: five }));
  } finally {
    await db.close();
  }
});

test("reports: own-only visibility, no duplicates, three reporters hide a listing, admin review", async () => {
  const { db, query, as, admin, listing } = await setup();
  try {
    const id = await listing();
    await as(buyer);
    const first = (
      await query(
        "select report_content(null,$1,'scam','Asked me to pay first') as r",
        [id],
      )
    )[0].r;
    assert.deepEqual(first, { ok: true, hidden: false });
    await assert.rejects(
      query("select report_content(null,$1,'scam',null)", [id]),
      /already reported/,
    );
    await as(seller);
    await assert.rejects(
      query("select report_content(null,$1,'scam',null)", [id]),
      /cannot report yourself/,
    );
    await assert.rejects(
      query("insert into reports(reported_user_id,reason) values($1,'scam')", [
        buyer,
      ]),
      /permission denied/,
    );
    // The seller cannot see who reported them.
    assert.equal((await query("select * from reports")).length, 0);
    await as(buyer);
    assert.equal((await query("select * from reports")).length, 1);

    await as(other);
    await query("select report_content(null,$1,'misleading',null)", [id]);
    assert.equal(
      (await admin("select archived_at from listings where id=$1", [id]))[0]
        .archived_at,
      null,
    );
    await as(fourth);
    const third = (
      await query("select report_content(null,$1,'scam',null) as r", [id])
    )[0].r;
    assert.equal(third.hidden, true);
    const [hidden] = await admin(
      "select archived_at, archived_by from listings where id=$1",
      [id],
    );
    assert.ok(hidden.archived_at);
    assert.equal(hidden.archived_by, null);

    // Students cannot resolve; the admin sees all three and dismisses them,
    // which restores the automatically hidden listing.
    await as(buyer);
    const [report] = await query("select id from reports");
    await assert.rejects(
      query("select resolve_report($1,'dismiss')", [report.id]),
      /Admin access required/,
    );
    await as(staff);
    assert.equal((await query("select * from reports")).length, 3);
    await query("select resolve_report($1,'dismiss')", [report.id]);
    assert.equal(
      (await admin("select archived_at from listings where id=$1", [id]))[0]
        .archived_at,
      null,
    );
    assert.equal(
      (
        await admin(
          "select count(*)::int as n from reports where status='DISMISSED' and resolved_by=$1",
          [staff],
        )
      )[0].n,
      3,
    );

    // A new report can be actioned: the listing is archived by the admin.
    await as(buyer);
    await query("select report_content(null,$1,'prohibited',null)", [id]);
    await as(staff);
    const [open] = await query("select id from reports where status='OPEN'");
    await query("select resolve_report($1,'action')", [open.id]);
    const [archived] = await admin(
      "select archived_at, archived_by from listings where id=$1",
      [id],
    );
    assert.ok(archived.archived_at);
    assert.equal(archived.archived_by, staff);

    // A user can be reported without a listing (e.g. from chat).
    await as(buyer);
    await query("select report_content($1,null,'harassment','Rude')", [other]);
    await assert.rejects(
      query("select report_content($1,$2,'scam',null)", [other, id]),
      /belongs to someone else/,
    );
  } finally {
    await db.close();
  }
});

test("blocking cancels pending pickups and stops new reservations and chat both ways", async () => {
  const { db, query, as, admin, listing } = await setup();
  try {
    const id = await listing("Kettle");
    const second = await listing("Lamp");
    await as(buyer);
    const reservationId = (
      await query("select reserve_item($1,'Today') as id", [id])
    )[0].id;
    await query(
      "insert into reservation_messages(reservation_id,body) values($1,'Hi')",
      [reservationId],
    );

    await as(seller);
    assert.equal(
      (await query("select block_user($1) as n", [buyer]))[0].n,
      1,
    );
    assert.equal(
      (await admin("select status from listings where id=$1", [id]))[0].status,
      "AVAILABLE",
    );
    assert.equal(
      (
        await admin("select status from reservations where id=$1", [
          reservationId,
        ])
      )[0].status,
      "CANCELLED",
    );
    await assert.rejects(
      query("select block_user($1)", [seller]),
      /cannot block yourself/,
    );
    assert.equal((await query("select * from user_blocks")).length, 1);

    // The blocked buyer cannot see the block, reserve again, or keep chatting.
    await as(buyer);
    assert.equal((await query("select * from user_blocks")).length, 0);
    await assert.rejects(
      query("select reserve_item($1,'Today')", [second]),
      /blocked/,
    );
    await assert.rejects(
      query(
        "insert into reservation_messages(reservation_id,body) values($1,'Hello?')",
        [reservationId],
      ),
      /row-level security/,
    );
    // Others are unaffected.
    await as(other);
    await query("select reserve_item($1,'Today')", [second]);

    // Unblocking restores normal behaviour.
    await as(seller);
    await query("select unblock_user($1)", [buyer]);
    await as(buyer);
    await query("select reserve_item($1,'Today')", [id]);
  } finally {
    await db.close();
  }
});
