import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App.jsx';
import { SignInGate } from './auth/SignInGate.jsx';
import { PagesSignInGate } from './auth/PagesSignInGate.jsx';

const InventorySignIn = import.meta.env.MODE === 'github-pages' ? PagesSignInGate : SignInGate;

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <InventorySignIn>
      <App />
    </InventorySignIn>
  </React.StrictMode>,
);
