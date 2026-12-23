-- Isolated staging only; read-only; all mismatch counts must be zero.
BEGIN TRANSACTION READ ONLY;
SELECT 'appointments.client_id' AS relation, count(*) AS mismatches
FROM appointments a JOIN clients c ON a.client_id = c.id WHERE a.tenant_id <> c.tenant_id
UNION ALL SELECT 'appointments.barber_id', count(*) FROM appointments a JOIN barbers b ON a.barber_id=b.id WHERE a.tenant_id<>b.tenant_id
UNION ALL SELECT 'appointments.service_id', count(*) FROM appointments a JOIN services s ON a.service_id=s.id WHERE a.tenant_id<>s.tenant_id
UNION ALL SELECT 'appointments.branch_id', count(*) FROM appointments a JOIN branches b ON a.branch_id=b.id WHERE a.tenant_id<>b.tenant_id
UNION ALL SELECT 'reviews.appointment_id', count(*) FROM reviews r JOIN appointments a ON r.appointment_id=a.id WHERE r.tenant_id<>a.tenant_id
UNION ALL SELECT 'reviews.client_id', count(*) FROM reviews r JOIN clients c ON r.client_id=c.id WHERE r.tenant_id<>c.tenant_id
UNION ALL SELECT 'reviews.barber_id', count(*) FROM reviews r JOIN barbers b ON r.barber_id=b.id WHERE r.tenant_id<>b.tenant_id
UNION ALL SELECT 'barbers.user_id', count(*) FROM barbers b JOIN users u ON b.user_id=u.id WHERE b.tenant_id IS DISTINCT FROM u.tenant_id OR u.role <> 'BARBER'
UNION ALL SELECT 'barbers.branch_id', count(*) FROM barbers b JOIN branches br ON b.branch_id=br.id WHERE b.tenant_id<>br.tenant_id
UNION ALL SELECT 'pos_sales.client_id', count(*) FROM pos_sales s JOIN clients c ON s.client_id=c.id WHERE s.tenant_id<>c.tenant_id
UNION ALL SELECT 'client_memberships.client_id', count(*) FROM client_memberships m JOIN clients c ON m.client_id=c.id WHERE m.tenant_id<>c.tenant_id
UNION ALL SELECT 'client_memberships.plan_id', count(*) FROM client_memberships m JOIN membership_plans p ON m.plan_id=p.id WHERE m.tenant_id<>p.tenant_id
UNION ALL SELECT 'barber_services.barber_id', count(*) FROM public.barber_services a JOIN public.barbers b ON a.barber_id=b.id WHERE a.tenant_id<>b.tenant_id
UNION ALL SELECT 'barber_services.service_id', count(*) FROM public.barber_services a JOIN public.services b ON a.service_id=b.id WHERE a.tenant_id<>b.tenant_id
UNION ALL SELECT 'barber_schedules.barber_id', count(*) FROM public.barber_schedules a JOIN public.barbers b ON a.barber_id=b.id WHERE a.tenant_id<>b.tenant_id
UNION ALL SELECT 'time_blocks.barber_id', count(*) FROM public.time_blocks a JOIN public.barbers b ON a.barber_id=b.id WHERE a.tenant_id<>b.tenant_id
UNION ALL SELECT 'notification_logs.appointment_id', count(*) FROM public.notification_logs a JOIN public.appointments b ON a.appointment_id=b.id WHERE a.tenant_id<>b.tenant_id;
ROLLBACK;
