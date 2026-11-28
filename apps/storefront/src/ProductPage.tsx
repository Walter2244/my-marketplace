import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, type ProductSummary, type PublicLivestockRecords, type VendorRating } from "@acme/client";
import { api } from "./api";
import { useSession } from "./session";

function formatPrice(cents: number, currency: string): string {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
}

function unitLabel(unit: ProductSummary["unitOfSale"]): string {
  switch (unit) {
    case "PER_HEAD": return "per head";
    case "PER_KG": return "per kg";
    case "PER_CRATE": return "per crate";
    default: return "each";
  }
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
}

const pageStyle = { maxWidth: 900, margin: "0 auto", padding: "1rem", fontFamily: "system-ui, sans-serif" };

type CartLine = { quantity: number; stock: number | null };

export default function ProductPage() {
  const { id } = useParams();
  const { token } = useSession();
  const [product, setProduct] = useState<ProductSummary | null>(null);
  const [records, setRecords] = useState<PublicLivestockRecords | null>(null);
  const [rating, setRating] = useState<VendorRating | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [cartMessage, setCartMessage] = useState<string | null>(null);
  const [cartError, setCartError] = useState<string | null>(null);
  const [cartLine, setCartLine] = useState<CartLine | null>(null);

  useEffect(() => {
    let cancelled = false;
    const productId = Number(id);
    setProduct(null);
    setRecords(null);
    setRating(null);
    setNotFound(false);
    setError(null);
    setCartMessage(null);
    setCartError(null);

    if (!Number.isInteger(productId) || productId < 1) {
      setNotFound(true);
      return;
    }

    api.catalogue.products
      .get(productId)
      .then(async (p) => {
        if (cancelled) return;
        setProduct(p);
        const [livestock, vendorRating] = await Promise.all([
          api.livestock.records(productId),
          api.reviews.reviews.vendorRating(p.vendor.id),
        ]);
        if (cancelled) return;
        setRecords(livestock);
        setRating(vendorRating);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err instanceof Error ? err.message : "Could not load this product");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  // How many of this product the buyer already has in their cart
  useEffect(() => {
    if (!token) {
      setCartLine(null);
      return;
    }
    let cancelled = false;
    const productId = Number(id);
    api.cart
      .get(token)
      .then((cart) => {
        if (cancelled) return;
        const line = cart.items.find((l) => l.product.id === productId);
        setCartLine(line ? { quantity: line.quantity, stock: line.product.quantity } : null);
      })
      .catch(() => {
        if (!cancelled) setCartLine(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token, id]);

  async function addToCart() {
    if (!token || !product) return;
    setAdding(true);
    setCartMessage(null);
    setCartError(null);
    try {
      const cart = await api.cart.addItem(token, product.id, 1);
      const line = cart.items.find((l) => l.product.id === product.id);
      setCartLine(line ? { quantity: line.quantity, stock: line.product.quantity } : null);
      setCartMessage("Added to cart.");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setCartError("Your sign-in has expired. Please sign in again.");
      } else if (err instanceof ApiError && err.status === 409) {
        setCartError("There is not enough stock for that.");
      } else {
        setCartError("Could not add this to your cart.");
      }
    } finally {
      setAdding(false);
    }
  }

  if (notFound) {
    return (
      <main style={pageStyle}>
        <p>This product could not be found.</p>
        <Link to="/">Back to the marketplace</Link>
      </main>
    );
  }

  if (error && product === null) {
    return (
      <main style={pageStyle}>
        <p role="alert" style={{ color: "#a00" }}>{error}</p>
        <Link to="/">Back to the marketplace</Link>
      </main>
    );
  }

  if (product === null) {
    return <main style={pageStyle}><p>Loading product...</p></main>;
  }

  const hasLivestockRecords =
    records !== null &&
    (records.identification !== null || records.healthRecords.length > 0 || records.declaration !== null);

  const allInCart = cartLine !== null && cartLine.stock !== null && cartLine.quantity >= cartLine.stock;

  return (
    <main style={pageStyle}>
      <Link to="/">Back to the marketplace</Link>

      <h1 style={{ marginBottom: "0.25rem" }}>{product.title}</h1>
      <p style={{ fontSize: "1.25rem", margin: "0 0 0.5rem" }}>
        {formatPrice(product.priceCents, product.currency)} {unitLabel(product.unitOfSale)}
      </p>
      <p style={{ margin: "0 0 1rem", color: "#555" }}>
        Sold by {product.vendor.name}
        {product.category ? ` ${"\u00B7"} ${product.category.name}` : ""}
        {` ${"\u00B7"} `}
        {product.inStock ? "In stock" : "Out of stock"}
      </p>

      {token ? (
        <div style={{ margin: "0 0 1rem" }}>
          <button type="button" onClick={addToCart} disabled={!product.inStock || adding || allInCart}>
            {adding ? "Adding..." : "Add to cart"}
          </button>
          {allInCart && <p style={{ color: "#555" }}>All available stock is already in your cart.</p>}
          {cartMessage && (
            <span style={{ marginLeft: "0.75rem" }}>
              {cartMessage} <Link to="/cart">View cart</Link>
            </span>
          )}
          {cartError && <p role="alert" style={{ color: "#a00" }}>{cartError}</p>}
        </div>
      ) : (
        <p style={{ margin: "0 0 1rem" }}>
          <Link to="/sign-in" state={{ from: `/products/${product.id}` }}>Sign in to add to cart</Link>
        </p>
      )}

      <p>{product.description ?? "No description provided."}</p>

      {product.attributes.length > 0 && (
        <section>
          <h2 style={{ fontSize: "1.1rem" }}>Details</h2>
          <ul>
            {product.attributes.map((a) => (
              <li key={a.name}>{a.name}: {a.value}</li>
            ))}
          </ul>
        </section>
      )}

      {hasLivestockRecords && records && (
        <section>
          <h2 style={{ fontSize: "1.1rem" }}>Livestock records</h2>
          {records.identification && <p>Tag number: {records.identification.tagNumber}</p>}
          {records.healthRecords.length > 0 && (
            <ul>
              {records.healthRecords.map((r, i) => (
                <li key={i}>
                  {r.kind.toLowerCase()} on {formatDate(r.recordedOn)}: {r.description}
                </li>
              ))}
            </ul>
          )}
          {records.declaration && (
            <p style={{ color: "#555" }}>
              Health declaration made {formatDate(records.declaration.declaredAt)}.
            </p>
          )}
        </section>
      )}

      <section>
        <h2 style={{ fontSize: "1.1rem" }}>Vendor rating</h2>
        {rating === null ? (
          <p>Loading rating...</p>
        ) : rating.reviewCount === 0 ? (
          <p>No reviews yet.</p>
        ) : (
          <p>
            {rating.averageRating?.toFixed(1)} out of 5, from {rating.reviewCount}{" "}
            {rating.reviewCount === 1 ? "review" : "reviews"}.
          </p>
        )}
      </section>
    </main>
  );
}