import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  ImagePlus,
  Camera,
  MapPin,
  Star,
  X,
} from "lucide-react";
import { categories, residences, periods } from "../data/catalog";
import { useApp } from "../context/store";
import { ProductImage } from "../components/UI";
import BackButton from "../components/BackButton";
import {
  blobToDataUrl,
  compressImage,
  dataUrlToBlob,
  validateSourceImage,
} from "../utils/images";
import { MAX_PHOTOS } from "../lib/marketplaceApi";

export default function Sell() {
  const { state, dispatch, notify, uploadImage } = useApp();
  const navigate = useNavigate();
  const { id } = useParams();
  const existing = state.listings.find((item) => item.id === id);
  const [form, setForm] = useState(() =>
    existing ? { ...existing, images: existing.images || [] } : {
      name: "",
      category: "Lamps",
      condition: "Good",
      price: "",
      residence: state.currentUser.residence,
      description: "",
      pickup: ["Today"],
      imageIndex: 0,
      images: [],
    },
  );
  const [free, setFree] = useState(existing?.price === 0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  function update(key, value) {
    setForm((previous) => ({ ...previous, [key]: value }));
  }
  const photos = form.images;
  const setPhotos = (next) =>
    setForm((previous) => ({
      ...previous,
      images: typeof next === "function" ? next(previous.images) : next,
    }));
  // Resize each photo to ~1200 px WebP in the browser, then upload it to
  // Supabase Storage. Without Storage (offline preview) it is kept inline.
  async function store(blob, ext, type) {
    return uploadImage
      ? uploadImage(blob, ext, type)
      : blobToDataUrl(blob);
  }
  async function upload(event) {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    const room = MAX_PHOTOS - photos.length;
    if (room <= 0) {
      setError(`You can add up to ${MAX_PHOTOS} photos.`);
      return;
    }
    const chosen = files.slice(0, room);
    const problem = chosen.map(validateSourceImage).find(Boolean);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(
      files.length > room
        ? `Only the first ${room} photo${room === 1 ? "" : "s"} were added (${MAX_PHOTOS} max).`
        : "",
    );
    try {
      for (const file of chosen) {
        const { blob, type, ext } = await compressImage(file);
        const src = await store(blob, ext, type);
        setPhotos((previous) =>
          previous.length < MAX_PHOTOS ? [...previous, src] : previous,
        );
      }
    } catch (e) {
      setError(e.message || "That photo could not be used. Try another.");
    } finally {
      setBusy(false);
    }
  }
  function movePhoto(index, step) {
    setPhotos((previous) => {
      const next = [...previous];
      const target = index + step;
      if (target < 0 || target >= next.length) return previous;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }
  // Older listings kept one photo inline; move it to Storage on save so it
  // can sit alongside new photos.
  async function storedPhotos() {
    if (!uploadImage || !photos.some((src) => src.startsWith("data:")))
      return photos;
    const out = [];
    for (const src of photos) {
      if (!src.startsWith("data:")) {
        out.push(src);
        continue;
      }
      const blob = dataUrlToBlob(src);
      const ext = blob.type === "image/webp" ? "webp" : blob.type === "image/png" ? "png" : "jpg";
      out.push(await uploadImage(blob, ext, blob.type));
    }
    return out;
  }
  async function submit(event) {
    event.preventDefault();
    if (busy || submitting) return;
    if (!form.pickup.length) {
      setError("Choose at least one pickup period.");
      return;
    }
    try {
      setSubmitting(true);
      const images = await storedPhotos();
      const next = await dispatch({
        type: id ? "update" : "create",
        id,
        listing: {
          ...form,
          images,
          price: free ? 0 : Number(form.price),
          distance: [150, 380, 620, 800, 950][
            residences.indexOf(form.residence)
          ],
        },
      });
      notify(
        id ? "Listing updated." : "Your item is listed. Give it another home!",
      );
      navigate(`/item/${next.listing.id}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  }
  if (
    id &&
    (!existing ||
      existing.sellerId !== state.currentUser.id ||
      existing.status !== "AVAILABLE" ||
      existing.archived_at)
  )
    return (
      <div className="container page">
        <h1>Listing cannot be edited.</h1>
        <p>Only your available listings can be edited.</p>
      </div>
    );
  return (
    <div className="container page sell-page">
      <BackButton fallback="/activity" />
      <div className="page-heading">
        <span className="eyebrow muted">LESS CLUTTER. MORE POSSIBILITIES.</span>
        <h1>{id ? "Edit listing" : "Sell / Give Away"}</h1>
      </div>
      <form className="sell-layout" onSubmit={submit}>
        <div className="form-main">
          <section className="form-section">
            <div className="form-section-heading">
              <span>01</span>
              <h2>The good stuff</h2>
            </div>
            <label className="field">
              Item name
              <input
                required
                maxLength={80}
                placeholder="e.g. Black desk lamp"
                value={form.name}
                onChange={(e) => update("name", e.target.value)}
              />
            </label>
            <div className="two-fields">
              <label className="field">
                Category
                <select
                  value={form.category}
                  onChange={(e) => update("category", e.target.value)}
                >
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                Condition
                <select
                  value={form.condition}
                  onChange={(e) => update("condition", e.target.value)}
                >
                  {["Like New", "Good", "Fair"].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="field">
              Description
              <textarea
                required
                rows={4}
                maxLength={1500}
                placeholder="e.g. 60 cm wide, small scratch on the side."
                aria-describedby="description-help"
                value={form.description}
                onChange={(e) => update("description", e.target.value)}
              />
              <span id="description-help" className="small muted">
                Mention size, condition, defects, or anything the next owner
                should know.
              </span>
            </label>
          </section>
          <section className="form-section">
            <div className="form-section-heading">
              <span>02</span>
              <h2>Name your price</h2>
            </div>
            <div className="segmented">
              <button
                type="button"
                className={!free ? "selected" : ""}
                aria-pressed={!free}
                onClick={() => setFree(false)}
              >
                Sell
              </button>
              <button
                type="button"
                className={free ? "selected" : ""}
                aria-pressed={free}
                onClick={() => setFree(true)}
              >
                Give Away
              </button>
            </div>
            {free ? (
              <div className="free-message">
                <strong>FREE</strong>
                <span>A small kindness goes a long way.</span>
              </div>
            ) : (
              <label className="field">
                Price (Rp)
                <input
                  required
                  type="number"
                  min="1"
                  max="100000000"
                  step="1"
                  placeholder="35,000"
                  value={form.price}
                  onChange={(e) => update("price", e.target.value)}
                />
              </label>
            )}
          </section>
          <section className="form-section">
            <div className="form-section-heading">
              <span>03</span>
              <h2>A place to meet</h2>
            </div>
            <label className="field">
              Residence
              <select
                value={form.residence}
                onChange={(e) => update("residence", e.target.value)}
              >
                {residences.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <p className="small muted">
              <MapPin size={14} /> Meet in the residence lobby or a shared
              public area.
            </p>
            <fieldset className="pickup-options">
              <legend>Pickup availability</legend>
              {periods.map((period) => (
                <label
                  key={period}
                  className={form.pickup.includes(period) ? "chosen" : ""}
                >
                  <input
                    type="checkbox"
                    checked={form.pickup.includes(period)}
                    onChange={(e) =>
                      update(
                        "pickup",
                        e.target.checked
                          ? [...form.pickup, period]
                          : form.pickup.filter((p) => p !== period),
                      )
                    }
                  />
                  {period}
                </label>
              ))}
            </fieldset>
          </section>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button disabled={busy || submitting} className="button primary full">
            {submitting
              ? "Saving…"
              : busy
                ? "Reading photo…"
                : id
                  ? "Save changes"
                  : "List item"}
            <ArrowRight size={18} />
          </button>
          <p className="small muted">
            Your listing will be visible in the shared marketplace.
          </p>
        </div>
        <aside className="photo-section">
          <h2>
            <Camera size={21} /> Photos (optional)
          </h2>
          <ProductImage
            item={{
              ...form,
              image: photos[0] || null,
              name: form.name || "Listing photo preview",
            }}
          />
          {photos.length > 0 && (
            <ol className="photo-strip" aria-label="Your photos, in order">
              {photos.map((src, index) => (
                <li key={src.slice(-60) + index}>
                  <img src={src} alt={`Photo ${index + 1}`} />
                  {index === 0 && <span className="cover-tag">Cover</span>}
                  <div className="photo-tools">
                    <button
                      type="button"
                      className="icon-button"
                      disabled={index === 0}
                      onClick={() => movePhoto(index, -1)}
                      aria-label={`Move photo ${index + 1} earlier`}
                    >
                      <ArrowLeft size={15} />
                    </button>
                    {index > 0 && (
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => movePhoto(index, -index)}
                        aria-label={`Make photo ${index + 1} the cover`}
                      >
                        <Star size={15} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() =>
                        setPhotos((previous) =>
                          previous.filter((_, i) => i !== index),
                        )
                      }
                      aria-label={`Remove photo ${index + 1}`}
                    >
                      <X size={15} />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {photos.length < MAX_PHOTOS && (
            <label className="button secondary full upload-label">
              <ImagePlus size={18} />{" "}
              {photos.length ? "Add more photos" : "Upload photos"}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={busy}
                onChange={upload}
              />
            </label>
          )}
          <p className="small muted">
            {busy
              ? "Optimising your photos\u2026"
              : `Up to ${MAX_PHOTOS} photos \u00b7 JPG, PNG or WebP \u00b7 resized to 1200 px. The first photo is the cover.`}
            <br />
            Show the front, the back and any marks. No photo? We’ll use a
            labelled illustrative photo.
          </p>
        </aside>
      </form>
    </div>
  );
}
