import 'react-native';
import React from 'react';
import App from '../App';
import renderer from 'react-test-renderer';

it('renders the offline-gated shell without crashing', () => {
  renderer.create(<App />);
});
