export interface AuthProvider {
	protocol: string;
	name: string;
	icon?: string;
	label?: string;
	allowPublicRegistration?: boolean;
}
