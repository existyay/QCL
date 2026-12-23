import { mount } from 'svelte';
import App from './App.svelte';
import './styles.css';

const target = document.getElementById('root');
if (!target) throw new Error('missing #root');

const app = mount(App, { target });
export default app;
