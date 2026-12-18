import appIcon from '../assets/food-inventory-icon.svg';

export function Brand({ mobile = false }) {
  return <div className={mobile ? 'mobile-brand' : 'brand'}>
    <span className="brand-mark" aria-hidden="true"><img src={appIcon} alt="" /></span>
    <span>food-inventory</span>
  </div>;
}

