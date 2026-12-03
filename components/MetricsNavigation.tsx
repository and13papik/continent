import React from 'react';
import { NavLink } from 'react-router-dom';
import './MetricsNavigation.css';

export default function MetricsNavigation() {
  return <nav className="ct-metrics-navigation" aria-label="Разделы метрики">
    <NavLink end to="/metrics">Операторы</NavLink>
    <NavLink to="/metrics/models">Модели</NavLink>
  </nav>;
}
