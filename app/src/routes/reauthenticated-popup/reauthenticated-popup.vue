<script setup lang="ts">
import { REAUTHENTICATION_CHANNEL } from '@/utils/reauthentication';
import { onMounted } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();

// 188 A: the SSO proof's popup lands here, tells the Studio and closes
onMounted(() => {
	const proofChannel = new BroadcastChannel(REAUTHENTICATION_CHANNEL);

	proofChannel.postMessage({ refusalCode: route.query.reason ?? null });
	proofChannel.close();
	window.close();
});
</script>

<template>
	<div />
</template>
