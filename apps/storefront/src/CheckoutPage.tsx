import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, type Cart, type DeliveryChoices, type DeliveryMethod, type Order } from "@acme/client";
import { api } from "./api";
import { useSession } from "./session";
import { checkAddress, emptyAddress, type AddressFields } from "./address";

const pageStyle = { maxWidth: 900, margin: "0 auto", padding: "1rem", fontFamily: "system-ui, sans-serif" };

const METHOD_LABELS: Record<DeliveryMethod, string> = {
  NONE: "No delivery",
  COLLECTION: "Collection",
  FLAT_FEE: "Delivery at a flat fee",
  QUOTE: "Delivery by quote",
};

function formatPrice(cents: number, currency: string | null): string {
  return new Intl.NumberFormat("en", { style: "currency", currency: currency ?? "USD" }).format(cents / 100);
}

// The delivery methods every item from one vendor offers. A method is shown only if all of that vendor's items support it.
function methodsFor(cart: Cart, vendorId: number, offeredByProduct: Map<number, DeliveryMethod[]>): DeliveryMethod[] {
  const items = cart.items.filter((l) => l.product.vendor.id === vendorId);
  if (items.length === 0) return [];
  const lists = items.map((l) => offeredByProduct.get(l.product.id) ?? []);
  return (["COLLECTION", "FLAT_FEE", "QUOTE"] as DeliveryMethod[]).filter((m) => lists.every((list) => list.includes(m)));
}

// Items from one vendor that have no delivery option at all. Each one blocks checkout for that vendor.
function itemsWithNoOption(cart: Cart, vendorId: number, offeredByProduct: Map<number, DeliveryMethod[]>): string[] {
  return cart.items
    .filter((l) => l.product.vendor.id === vendorId && (offeredByProduct.get(l.product.id) ?? []).length === 0)
    .map((l) => l.product.title);
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// Explains why a seller's items cannot be delivered together, naming the items that block it
function blockMessage(vendorName: string, cart: Cart, vendorId: number, offeredByProduct: Map<number, DeliveryMethod[]>): string {
  const blocked = itemsWithNoOption(cart, vendorId, offeredByProduct);
  if (blocked.length > 0) {
    const verb = blocked.length === 1 ? "has" : "have";
    const pronoun = blocked.length === 1 ? "it" : "them";
    return `${joinNames(blocked)} ${verb} no delivery option set. Remove ${pronoun} from your cart, or ask ${vendorName} to set one.`;
  }
  return `The items from ${vendorName} have no delivery method in common. Remove one of them from your cart to continue.`;
}

export default function CheckoutPage() {
  const { token, signOut } = useSession();
  const navigate = useNavigate();
  const [cart, setCart] = useState<Cart | null>(null);
  const [offered, setOffered] = useState<Map<number, DeliveryMethod[]>>(new Map());
  const [optionsLoaded, setOptionsLoaded] = useState(false);
  const [address, setAddress] = useState<AddressFields>(emptyAddress);
  const [choices, setChoices] = useState<Record<string, DeliveryMethod>>({});
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) navigate("/sign-in", { state: { from: "/checkout" } });
  }, [token, navigate]);

  // Load the cart, then ask each product which delivery options it offers
  useEffect(() => {
    if (!token) return;
    api.cart
      .get(token)
      .then(async (c) => {
        setCart(c);
        const entries = await Promise.all(
          c.items.map(async (l) => {
            const options = await api.catalogue.products.deliveryOptions(l.product.id).catch(() => []);
            const methods = options.map((o) => o.kind as DeliveryMethod);
            return [l.product.id, methods] as const;
          })
        );
        setOffered(new Map(entries));
        setOptionsLoaded(true);
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) {
          signOut();
          navigate("/sign-in");
        } else {
          setError(err instanceof Error ? err.message : "Could not load your cart");
        }
      });
  }, [token, signOut, navigate]);

  const vendors = cart ? [...new Map(cart.items.map((l) => [l.product.vendor.id, l.product.vendor])).values()] : [];
  const blockedVendor =
    cart !== null && optionsLoaded && vendors.some((v) => methodsFor(cart, v.id, offered).length === 0);

  function setField(key: keyof AddressFields, value: string) {
    setAddress((a) => ({ ...a, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !cart || !optionsLoaded) return;

    const found = checkAddress(address);
    setProblems(found);
    if (found.length > 0) return;

    const deliveryChoices: DeliveryChoices = {};
    for (const vendor of vendors) {
      const allowed = methodsFor(cart, vendor.id, offered);
      if (allowed.length === 0) {
        setProblems([blockMessage(vendor.name, cart, vendor.id, offered)]);
        return;
      }
      const method = choices[String(vendor.id)];
      if (!method || !allowed.includes(method)) {
        setProblems([`Choose a delivery method for ${vendor.name}`]);
        return;
      }
      deliveryChoices[String(vendor.id)] = { method };
    }

    setBusy(true);
    setError(null);
    try {
      const order = await api.orders.checkout(token, {
        delivery: {
          name: address.name.trim(),
          phone: address.phone.trim(),
          line1: address.line1.trim(),
          line2: address.line2.trim() || undefined,
          city: address.city.trim(),
          postalCode: address.postalCode.trim(),
          country: address.country.trim(),
        },
        deliveryChoices,
      });
      setPlaced(order);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not place your order");
      // Reload the cart, so the buyer sees what is still there after a stock change
      const fresh = await api.cart.get(token).catch(() => null);
      if (fresh) setCart(fresh);
    } finally {
      setBusy(false);
    }
  }

  if (!token) return null;
  if (placed) {
    return (
      <main style={pageStyle}>
        <h1>Order placed</h1>
        <p>Order number <strong>{placed.id}</strong></p>
        <p>Total: <strong>{formatPrice(placed.totalCents, placed.currency)}</strong></p>
        <p>Status: <strong>Awaiting payment</strong>. Payment is not connected yet, so this order will not be paid until it is.</p>
        <p><Link to="/">Back to the marketplace</Link></p>
      </main>
    );
  }
  if (cart === null && error === null) return <main style={pageStyle}><p>Loading your checkout...</p></main>;
  if (cart && cart.items.length === 0) {
    return (
      <main style={pageStyle}>
        <h1>Checkout</h1>
        <p>Your cart is empty. <Link to="/">Browse the marketplace</Link></p>
      </main>
    );
  }

  return (
    <main style={pageStyle}>
      <h1>Checkout</h1>
      {error && <p role="alert" style={{ color: "#a00" }}>{error}</p>}

      <form onSubmit={handleSubmit} style={{ display: "grid", gap: "1.5rem" }} noValidate>
        <section style={{ display: "grid", gap: "0.75rem" }}>
          <h2 style={{ fontSize: "1.1rem", margin: 0 }}>Delivery address</h2>
          <label>Full name<input value={address.name} onChange={(e) => setField("name", e.target.value)} style={{ width: "100%" }} /></label>
          <label>Phone<input value={address.phone} onChange={(e) => setField("phone", e.target.value)} style={{ width: "100%" }} /></label>
          <label>Address line 1<input value={address.line1} onChange={(e) => setField("line1", e.target.value)} style={{ width: "100%" }} /></label>
          <label>Address line 2 (optional)<input value={address.line2} onChange={(e) => setField("line2", e.target.value)} style={{ width: "100%" }} /></label>
          <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
            <label>City<input value={address.city} onChange={(e) => setField("city", e.target.value)} /></label>
            <label>Postal code<input value={address.postalCode} onChange={(e) => setField("postalCode", e.target.value)} /></label>
            <label>Country<input value={address.country} onChange={(e) => setField("country", e.target.value)} /></label>
          </div>
        </section>

        {vendors.map((vendor) => {
          const allowed = cart && optionsLoaded ? methodsFor(cart, vendor.id, offered) : [];
          return (
            <section key={vendor.id} style={{ display: "grid", gap: "0.5rem" }}>
              <h2 style={{ fontSize: "1.1rem", margin: 0 }}>How {vendor.name} should deliver</h2>
              {!optionsLoaded ? (
                <p style={{ margin: 0, color: "#555" }}>Loading delivery options...</p>
              ) : allowed.length === 0 ? (
                <p role="status" style={{ margin: 0, color: "#a00" }}>
                  {cart ? blockMessage(vendor.name, cart, vendor.id, offered) : ""}
                </p>
              ) : (
                allowed.map((m) => (
                  <label key={m}>
                    <input
                      type="radio"
                      name={`vendor-${vendor.id}`}
                      checked={choices[String(vendor.id)] === m}
                      onChange={() => setChoices((c) => ({ ...c, [String(vendor.id)]: m }))}
                    />{" "}
                    {METHOD_LABELS[m]}
                  </label>
                ))
              )}
            </section>
          );
        })}

        {problems.length > 0 && (
          <ul role="alert" style={{ color: "#a00", margin: 0 }}>
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontSize: "1.2rem" }}>Total: {cart ? formatPrice(cart.totalCents, cart.currency) : ""}</strong>
          <button
            type="submit"
            disabled={busy || !optionsLoaded || !cart?.allAvailable || blockedVendor}
            style={{ padding: "0.5rem 1.25rem" }}
          >
            {busy ? "Placing order..." : "Place order"}
          </button>
        </div>
        {cart && !cart.allAvailable && (
          <p style={{ margin: 0, color: "#a00" }}>Some items are no longer available. <Link to="/cart">Review your cart</Link> first.</p>
        )}
      </form>
    </main>
  );
}