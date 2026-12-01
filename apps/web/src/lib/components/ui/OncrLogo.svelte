<span class="oncr-logo">
	<img
		class="light-logo"
		src="/branding/oncr.png"
		alt="Organizația Națională Cercetașii României"
		loading="lazy"
		width="190"
		height="61"
	/>
	<img
		class="dark-logo"
		src="/branding/oncr-monocrom.svg"
		alt="Organizația Națională Cercetașii României"
		loading="lazy"
		width="390"
		height="127"
	/>
</span>

<style>
	.oncr-logo {
		display: block;
		width: var(--oncr-logo-width, 190px);
		min-width: 0;
		max-width: 100%;
	}
	img {
		display: block;
		width: 100%;
		height: auto;
	}
	.dark-logo,
	:global(:root[data-theme='dark']) .light-logo {
		display: none;
	}
	:global(:root[data-theme='dark']) .dark-logo {
		display: block;
	}
	@media (prefers-color-scheme: dark) {
		:global(:root:not([data-theme='light']):not([data-theme='dark'])) .light-logo {
			display: none;
		}
		:global(:root:not([data-theme='light']):not([data-theme='dark'])) .dark-logo {
			display: block;
		}
	}
</style>
