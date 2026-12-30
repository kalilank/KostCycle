import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ProductImage } from "./UI";
import { productPhoto } from "../data/productPhotos";

// Seller photos for one listing: a large view, arrows, and thumbnails.
// Listings without photos fall back to the labelled illustrative photo.
export default function PhotoGallery({ item }) {
  const images = item.images?.length ? item.images : [];
  const [index, setIndex] = useState(0);
  const current = Math.min(index, Math.max(0, images.length - 1));
  const shown = { ...item, image: images[current] || null };
  const many = images.length > 1;
  const go = (step) =>
    setIndex((current + step + images.length) % images.length);
  return (
    <div className="gallery">
      <div
        className="detail-image"
        tabIndex={many ? 0 : undefined}
        aria-label={many ? `Photo ${current + 1} of ${images.length}` : undefined}
        onKeyDown={(event) => {
          if (!many) return;
          if (event.key === "ArrowLeft") go(-1);
          if (event.key === "ArrowRight") go(1);
        }}
      >
        <ProductImage item={shown} />
        <span className="photo-caption">
          {productPhoto(shown).label}
          {many && ` · ${current + 1} of ${images.length}`}
        </span>
        {many && (
          <>
            <button
              type="button"
              className="gallery-arrow previous"
              onClick={() => go(-1)}
              aria-label="Previous photo"
            >
              <ChevronLeft size={22} />
            </button>
            <button
              type="button"
              className="gallery-arrow next"
              onClick={() => go(1)}
              aria-label="Next photo"
            >
              <ChevronRight size={22} />
            </button>
          </>
        )}
      </div>
      {many && (
        <div className="gallery-thumbs">
          {images.map((src, i) => (
            <button
              type="button"
              key={src.slice(-60) + i}
              className={i === current ? "selected" : ""}
              aria-label={`Show photo ${i + 1}`}
              aria-pressed={i === current}
              onClick={() => setIndex(i)}
            >
              <img src={src} alt="" loading="lazy" decoding="async" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
