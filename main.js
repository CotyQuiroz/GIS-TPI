import 'ol/ol.css';
import './style.css';

import {Map, View} from 'ol';
import {fromLonLat} from 'ol/proj';
import {defaults as defaultControls, Attribution} from 'ol/control';
import {defaults as defaultInteractions} from 'ol/interaction';

import {INITIAL_VIEW} from './src/config.js';
import {setupNavigation} from './src/navigation.js';
import {setupLayers} from './src/layers.js';

const map = new Map({
  target: 'map',
  keyboardEventTarget: document,
  layers: [],
  view: new View({
    center: fromLonLat(INITIAL_VIEW.lonLat),
    zoom: INITIAL_VIEW.zoom,
    minZoom: INITIAL_VIEW.minZoom,
    maxZoom: INITIAL_VIEW.maxZoom,
  }),
  controls: defaultControls({
    zoom: false,
    rotate: false,
    attribution: false,
  }).extend([
    new Attribution({
      collapsible: true,
      collapsed: true,
    }),
  ]),
  interactions: defaultInteractions(),
});

setupNavigation(map);
setupLayers(map);
