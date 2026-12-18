'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fuelway', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setKey: key => ipcRenderer.invoke('settings:setKey', key),
  planTrip: input => ipcRenderer.invoke('trip:plan', input),
  weatherFor: trip => ipcRenderer.invoke('weather:for', trip),
  findStops: (trip, request) => ipcRenderer.invoke('stops:find', trip, request),
  autocomplete: (text, sessionToken) => ipcRenderer.invoke('places:suggest', text, sessionToken),
  placeDetails: (placeId, sessionToken) => ipcRenderer.invoke('places:details', placeId, sessionToken),
  getCars: () => ipcRenderer.invoke('cars:get'),
  saveCar: (draft, id) => ipcRenderer.invoke('cars:save', draft, id),
  deleteCar: id => ipcRenderer.invoke('cars:delete', id),
  chooseCar: id => ipcRenderer.invoke('cars:choose', id),
  mapSession: () => ipcRenderer.invoke('map:session'),
  getFeatures: () => ipcRenderer.invoke('features:get'),
  platform: 'desktop',
  copyText: text => ipcRenderer.invoke('clipboard:write', text),
  onProgress: fn => {
    const handler = (_e, msg) => fn(msg);
    ipcRenderer.on('trip:progress', handler);
    return () => ipcRenderer.removeListener('trip:progress', handler);
  },
});
