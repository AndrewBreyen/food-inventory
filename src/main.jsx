import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App.jsx';
import { SignInGate } from './auth/SignInGate.jsx';
import { PagesSignInGate } from './auth/PagesSignInGate.jsx';
import { fetchRuntimeConfig } from './auth/runtime-config.js';

const InventorySignIn = import.meta.env.MODE === 'github-pages' ? PagesSignInGate : SignInGate;

// Start the settings request before the first render, not after it.
const runtimeConfig = fetchRuntimeConfig();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <InventorySignIn runtimeConfig={runtimeConfig}>
      <App />
    </InventorySignIn>
  </React.StrictMode>,
);
