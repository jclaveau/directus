import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { defineComponent } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('@/api', () => ({ default: { post: vi.fn() } }));
vi.mock('@/auth', () => ({ login: vi.fn() }));

import api from '@/api';
import { login } from '@/auth';
import VButton from '@/components/v-button.vue';
import VInput from '@/components/v-input.vue';
import { i18n } from '@/lang';
import RegisterForm from './register-form.vue';

const PasswordInput = defineComponent({
	props: { value: { type: String, default: null } },
	emits: ['input'],
	template: `<input
		class="password"
		@input="$emit('input', $event.target.value)"
	/>`,
});

function mountForm() {
	return mount(RegisterForm, {
		global: {
			plugins: [
				i18n,
				createRouter({
					history: createMemoryHistory(),
					routes: [{ path: '/', component: { template: '<div />' } }],
				}),
				createTestingPinia({ createSpy: vi.fn }),
			],
			components: {
				VButton,
				VInput,
				VNotice: { template: '<div class="v-notice"><slot /></div>' },
				InterfaceSystemInputPassword: PasswordInput,
			},
			directives: { focus: {}, tooltip: {} },
			stubs: { RouterLink: true, VIcon: true, VProgressCircular: true },
		},
	});
}

beforeEach(() => {
	vi.mocked(api.post).mockReset();
	vi.mocked(login).mockReset();
});

test('two different addresses send nothing (172.2 A)', async () => {
	const wrapper = mountForm();

	await wrapper.find('input[type="email"]').setValue('ana@gmail.com');
	await wrapper.find('.retyped-email input').setValue('ana@gmial.com');
	await wrapper.find('input.password').setValue('p4ss');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(wrapper.find('.emails-differ').text())
		.toBe('The two email addresses don\'t match.');

	expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBe('');
	expect(api.post).not.toHaveBeenCalled();
});

test('only the retyped address refuses a paste', async () => {
	const wrapper = mountForm();
	const emailPaste = new Event('paste', { bubbles: true, cancelable: true });
	const retypedPaste = new Event('paste', { bubbles: true, cancelable: true });

	wrapper.find('input[type="email"]').element.dispatchEvent(emailPaste);
	wrapper.find('.retyped-email input').element.dispatchEvent(retypedPaste);

	expect(emailPaste.defaultPrevented).toBe(false);
	expect(retypedPaste.defaultPrevented).toBe(true);
});

test('the same address registers', async () => {
	vi.mocked(api.post).mockResolvedValue({});
	const wrapper = mountForm();

	await wrapper.find('input[type="email"]').setValue('ana@gmail.com');
	await wrapper.find('.retyped-email input').setValue('ana@gmail.com');
	await wrapper.find('input.password').setValue('p4ss');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/users/register/email', {
		email: 'ana@gmail.com',
		password: 'p4ss',
	});
});

test('a domain without mail shows the server\'s reason (172.1 A)', async () => {
	vi.mocked(api.post).mockRejectedValue({
		response: {
			data: {
				errors: [{
					message: 'Invalid payload. "gmail.fr" receives no mail.',
					extensions: {
						code: 'INVALID_PAYLOAD',
						reason: '"gmail.fr" receives no mail',
					},
				}],
			},
		},
	});

	const wrapper = mountForm();

	await wrapper.find('input[type="email"]').setValue('ana@gmail.fr');
	await wrapper.find('.retyped-email input').setValue('ana@gmail.fr');
	await wrapper.find('input.password').setValue('p4ss');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(wrapper.find('.v-notice').text()).toBe('"gmail.fr" receives no mail.');
	expect(login).not.toHaveBeenCalled();
});
