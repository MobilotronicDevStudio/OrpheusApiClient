import { createApp, nextTick } from 'vue';
import './style.css';
import App from './App.vue';
import i18n from '@shared/locales';

const app = createApp(App);
app.use(i18n);
app.mount('#app');

nextTick(() => {
  document.getElementById('app-loading')?.remove();
});
