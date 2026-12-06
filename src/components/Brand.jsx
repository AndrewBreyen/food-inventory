export function Brand({ mobile = false }) {
  return <div className={mobile ? 'mobile-brand' : 'brand'}>
    <span className="brand-mark" aria-hidden="true">F</span>
    <span>food-inventory</span>
  </div>;
}

