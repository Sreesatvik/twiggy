import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './shared/base.css';
import './landing/landing.css';
import './auth/auth.css';
import './ordering/workspace.css';
import './chat/chat.css';
import './cart/cart.css';
import './shared/forms.css';
import './profile/profile.css';
import './shared/responsive.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
