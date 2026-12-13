export function LoadingCards() {
  return <div className="loading-cards" role="status" aria-live="polite">
    <div className="stats-grid">
      {[0, 1, 2, 3].map(card => <div className="stat-card loading-card" key={card}>
        <span className="loading-bar short"/><span className="loading-bar tall"/><span className="loading-bar wide"/>
      </div>)}
    </div>
    <section className="inventory-section">
      <div className="section-head"><div><div className="eyebrow">THE SHELVES</div><h2>Your foods</h2></div></div>
      <div className="product-list">
        {[0, 1, 2].map(row => <div className="product-row loading-row" key={row}>
          <div className="food-cell"><span className="loading-bar square"/><div className="food-content"><span className="loading-bar wide"/><span className="loading-bar short"/></div></div>
          <span className="loading-bar small"/>
        </div>)}
      </div>
    </section>
    <p className="loading-note">Loading your inventory…</p>
  </div>;
}
