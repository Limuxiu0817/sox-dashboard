import './styles.css';
import { mountApp } from './ui/app';
import { bootNativeChrome } from './native/bridge';

bootNativeChrome();
mountApp(document.getElementById('app')!);
