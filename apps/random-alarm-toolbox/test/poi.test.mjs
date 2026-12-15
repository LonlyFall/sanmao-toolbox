import assert from 'node:assert/strict';
import { rankNearbyPlaces, normalizeResult, applyGpsResult } from '../common/location/current.js';
const origin = { lat: 23, lng: 113 };
const places = [
  { name: '教学楼', lat: 23.002, lng: 113 },
  { name: '图书馆', lat: 23.001, lng: 113 },
  { name: '图书馆', lat: 23.003, lng: 113 },
  { name: '远处场所', lat: 24, lng: 113 },
  { name: '无坐标', lat: null, lng: 113 }
];
const ranked = rankNearbyPlaces(origin, places);
assert.deepEqual(ranked.map((p) => p.label), ['图书馆', '教学楼']);
assert.ok(ranked[0].distance > 110 && ranked[0].distance < 112);
assert.equal(rankNearbyPlaces({ lat: 999, lng: 113 }, places).length, 0);
const candidate = normalizeResult({ ok: true, ...origin, address: '某区', pois: places });
assert.equal(candidate.candidates.length, 2);
assert.equal(normalizeResult({ ok: true, ...origin }).candidates.length, 0);
assert.match(candidate.poiNotice, /手填/);
assert.equal(applyGpsResult({ place: '我的地点', placeSource: 'manual', candidate }).place, '我的地点');
assert.equal(applyGpsResult({ place: '我的常用地点', placeSource: 'common', candidate }).applied, false);
assert.equal(normalizeResult({ ok: false, error: 'PERMISSION_DENIED' }).ok, false);
console.log('issue17: 9 ranking/source/fallback/priority checks PASS (synthetic data, not live POI)');
